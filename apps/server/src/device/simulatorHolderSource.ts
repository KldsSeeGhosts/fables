/**
 * Compiled on the host by `SimulatorHolder.ts`. A non-persistent CoreSimulator boot ends when its
 * holder exits, and CoreSimulator ignores that exit once a newer boot of the UDID has started.
 */
export const SIMULATOR_HOLDER_SOURCE = String.raw`// Fables simulator holder. See apps/server/src/device/SimulatorHolder.ts.
//   sim-holder probe                      exit 0 when this Xcode supports held boots
//   sim-holder hold <udid> <record-dir>   boot, print one JSON line, leave a detached holder
#import <Foundation/Foundation.h>
#import <arpa/inet.h>
#import <dlfcn.h>
#import <fcntl.h>
#import <mach-o/dyld.h>
#import <netinet/in.h>
#import <poll.h>
#import <signal.h>
#import <spawn.h>
#import <stdio.h>
#import <string.h>
#import <sys/socket.h>
#import <sys/stat.h>
#import <time.h>
#import <unistd.h>

extern char **environ;

@interface NSObject (SimHolderSPI)
+ (id)sharedServiceContextForDeveloperDir:(NSString *)dir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSDictionary *)devicesByUDID;
- (BOOL)bootWithOptions:(NSDictionary *)options error:(NSError **)error;
- (unsigned long long)state;
@end

enum { StateShutdown = 1, StateBooting = 2, StateBooted = 3 };

static NSString *persistKey(void) {
  void *framework =
      dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW);
  if (!framework) return nil;
  NSString *__unsafe_unretained *key =
      (NSString *__unsafe_unretained *)dlsym(framework, "SimDeviceBootKeyPersist");
  Class context = NSClassFromString(@"SimServiceContext");
  Class device = NSClassFromString(@"SimDevice");
  Class set = NSClassFromString(@"SimDeviceSet");
  if (!key || !*key ||
      ![context respondsToSelector:@selector(sharedServiceContextForDeveloperDir:error:)] ||
      ![context instancesRespondToSelector:@selector(defaultDeviceSetWithError:)] ||
      ![set instancesRespondToSelector:@selector(devicesByUDID)] ||
      ![device instancesRespondToSelector:@selector(bootWithOptions:error:)] ||
      ![device instancesRespondToSelector:@selector(state)])
    return nil;
  return *key;
}

static NSString *developerDir(void) {
  NSString *dir = NSProcessInfo.processInfo.environment[@"DEVELOPER_DIR"];
  if (dir.length) return dir;
  NSString *selected =
      [NSFileManager.defaultManager destinationOfSymbolicLinkAtPath:@"/var/db/xcode_select_link"
                                                              error:nil];
  return selected.length ? selected : @"/Applications/Xcode.app/Contents/Developer";
}

static void report(int fd, NSString *event, NSString *detail) {
  NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"event" : event, @"detail" : detail ?: @""}
                                                 options:0
                                                   error:nil];
  write(fd, json.bytes, json.length);
  write(fd, "\n", 1);
}

static id findDevice(NSString *udid, NSError **error) {
  Class contextClass = NSClassFromString(@"SimServiceContext");
  id context = [contextClass sharedServiceContextForDeveloperDir:developerDir() error:error];
  id set = [context defaultDeviceSetWithError:error];
  NSUUID *uuid = [[NSUUID alloc] initWithUUIDString:udid];
  return uuid ? [set devicesByUDID][uuid] : nil;
}

static NSString *recordPath;
static NSString *heldUdid;
static NSString *token;

__attribute__((noreturn)) static void finish(void) {
  if (recordPath) unlink(recordPath.fileSystemRepresentation);
  _exit(0);  // No shutdown call: the bound port dying ends only this process's boot.
}

static void answer(int client) {
  int on = 1;
  setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
  struct pollfd ready = {.fd = client, .events = POLLIN};
  uint64_t deadline = clock_gettime_nsec_np(CLOCK_MONOTONIC) + 2 * NSEC_PER_SEC;
  char line[256];
  size_t used = 0;
  while (used < sizeof line - 1) {
    uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
    if (now >= deadline) break;
    int remaining = (int)((deadline - now + NSEC_PER_MSEC - 1) / NSEC_PER_MSEC);
    if (poll(&ready, 1, remaining) <= 0) break;
    ssize_t got = read(client, line + used, sizeof line - 1 - used);
    if (got <= 0) break;
    used += (size_t)got;
    if (memchr(line, '\n', used)) break;
  }
  line[used] = 0;
  char *end = strchr(line, '\n');
  if (!end) {
    close(client);
    return;
  }
  *end = 0;
  char *space = strchr(line, ' ');
  const char *expected = token.UTF8String;
  if (!space || (size_t)(space - line) != strlen(expected) ||
      timingsafe_bcmp(line, expected, strlen(expected)) != 0) {
    close(client);
    return;
  }
  const char *command = space + 1;
  if (strcmp(command, "ping") == 0) {
    NSString *reply = [NSString stringWithFormat:@"ok %@\n", heldUdid];
    write(client, reply.UTF8String, strlen(reply.UTF8String));
    close(client);
  } else if (strcmp(command, "release") == 0) {
    write(client, "releasing\n", 10);
    close(client);
    finish();
  } else {
    close(client);
  }
}

static BOOL writeRecord(NSString *dir, int port) {
  mkdir(dir.fileSystemRepresentation, 0700);
  NSData *json = [NSJSONSerialization dataWithJSONObject:@{
    @"udid" : heldUdid,
    @"pid" : @(getpid()),
    @"port" : @(port),
    @"token" : token
  }
                                                 options:0
                                                   error:nil];
  // Each boot owns a separate record, even if an earlier holder is still exiting.
  NSString *path = [dir stringByAppendingPathComponent:
      [NSString stringWithFormat:@"%@.%@.json", heldUdid, NSUUID.UUID.UUIDString]];
  NSString *temporary = [path stringByAppendingFormat:@".%d.tmp", getpid()];
  int fd = open(temporary.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL, 0600);
  if (fd < 0) return NO;
  BOOL written = write(fd, json.bytes, json.length) == (ssize_t)json.length;
  close(fd);
  if (!written || rename(temporary.fileSystemRepresentation, path.fileSystemRepresentation) != 0) {
    unlink(temporary.fileSystemRepresentation);
    return NO;
  }
  recordPath = path;
  return YES;
}

static int serve(NSString *udid, NSString *dir) {
  const int out = 3;
  fcntl(out, F_SETFD, FD_CLOEXEC);
  signal(SIGPIPE, SIG_IGN);
  signal(SIGHUP, SIG_IGN);
  NSString *key = persistKey();
  if (!key) {
    report(out, @"unsupported", @"CoreSimulator has no non-persistent boot");
    return 3;
  }
  NSError *error = nil;
  id device = findDevice(udid, &error);
  if (!device) {
    report(out, @"error", error.localizedDescription ?: @"Simulator not found");
    return 3;
  }
  // Only a boot this process starts is bound to it, so an existing boot is never adopted.
  if ([device state] != StateShutdown) {
    report(out, @"refused", @"Simulator is not shut down");
    return 4;
  }
  int listener = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in address = {0};
  address.sin_len = sizeof address;
  address.sin_family = AF_INET;
  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  socklen_t length = sizeof address;
  if (listener < 0 || bind(listener, (struct sockaddr *)&address, sizeof address) != 0 ||
      listen(listener, 4) != 0 || getsockname(listener, (struct sockaddr *)&address, &length) != 0) {
    report(out, @"error", @"Could not open the holder's control socket");
    return 6;
  }
  fcntl(listener, F_SETFD, FD_CLOEXEC);
  uint8_t secret[32];
  arc4random_buf(secret, sizeof secret);
  NSMutableString *hex = [NSMutableString string];
  for (size_t i = 0; i < sizeof secret; i++) [hex appendFormat:@"%02x", secret[i]];
  token = hex;
  heldUdid = udid;
  if (![device bootWithOptions:@{key : @NO} error:&error]) {
    report(out, @"boot-failed", error.localizedDescription);
    return 5;
  }
  if (!writeRecord(dir, ntohs(address.sin_port))) {
    report(out, @"error", @"Could not record the holder");
    finish();
  }
  report(out, @"booted", udid);
  close(out);

  dispatch_source_t accepts =
      dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, listener, 0, dispatch_get_main_queue());
  dispatch_source_set_event_handler(accepts, ^{
    @autoreleasepool {
      int client = accept(listener, NULL, NULL);
      if (client >= 0) answer(client);
    }
  });
  dispatch_resume(accepts);

  // Exit once this boot ends by other means, such as a manual shutdown.
  dispatch_source_t watch =
      dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
  dispatch_source_set_timer(watch, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC),
                            2 * NSEC_PER_SEC, NSEC_PER_SEC / 4);
  dispatch_source_set_event_handler(watch, ^{
    @autoreleasepool {
      unsigned long long state = [device state];
      if (state != StateBooted && state != StateBooting) finish();
    }
  });
  dispatch_resume(watch);
  dispatch_main();
}

static int hold(const char *udid, const char *dir) {
  char executable[4096];
  uint32_t size = sizeof executable;
  int fds[2];
  if (_NSGetExecutablePath(executable, &size) != 0 || pipe(fds) != 0) return 70;
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0);
  posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);
  posix_spawn_file_actions_adddup2(&actions, fds[1], 3);
  posix_spawnattr_t attributes;
  posix_spawnattr_init(&attributes);
  // Its own session, outside the server's process tree, so a server restart leaves the boot up.
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT);
  char *arguments[] = {executable, "serve", (char *)udid, (char *)dir, NULL};
  pid_t pid;
  int spawned = posix_spawn(&pid, executable, &actions, &attributes, arguments, environ);
  posix_spawnattr_destroy(&attributes);
  posix_spawn_file_actions_destroy(&actions);
  close(fds[1]);
  if (spawned != 0) {
    close(fds[0]);
    report(STDOUT_FILENO, @"error", @"Could not start the holder");
    return 70;
  }
  FILE *input = fdopen(fds[0], "r");
  char line[4096];
  NSData *json = input && fgets(line, sizeof line, input) ? [NSData dataWithBytes:line length:strlen(line)]
                                                          : nil;
  if (input) fclose(input);
  else close(fds[0]);
  NSDictionary *result = json ? [NSJSONSerialization JSONObjectWithData:json options:0 error:nil] : nil;
  if (![result isKindOfClass:NSDictionary.class]) {
    report(STDOUT_FILENO, @"error", @"The holder exited before booting");
    return 71;
  }
  report(STDOUT_FILENO, result[@"event"], result[@"detail"]);
  return [result[@"event"] isEqual:@"booted"] ? 0 : 1;
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc == 2 && strcmp(argv[1], "probe") == 0) return persistKey() ? 0 : 1;
    if (argc == 4 && strcmp(argv[1], "hold") == 0) return hold(argv[2], argv[3]);
    if (argc == 4 && strcmp(argv[1], "serve") == 0) return serve(@(argv[2]), @(argv[3]));
    fprintf(stderr, "usage: sim-holder probe | hold <udid> <record-dir>\n");
    return 64;
  }
}
`;
