import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  CaptainId,
  CommandId,
  EnvironmentId,
  fleetProjectIdForProject,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderError,
  ThreadId,
  type Captain,
  type DuetProjectProvisionInput,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { fakeSourceControlProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import { McpSchema, McpServer } from "effect/ai";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as CaptainService from "../../../captains/CaptainService.ts";
import * as CaptainStore from "../../../captains/CaptainStore.ts";
import { captainDelegationProject } from "../../../captains/captainDelegation.ts";
import * as DuetProjectProvisioning from "../../../captains/DuetProjectProvisioning.ts";
import { FleetProjectProbeResult } from "../../../captains/fleetProjectProbe.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as RuntimeLayer from "../../../orchestration-v2/runtimeLayer.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as PeerMcpClient from "../../../peer/PeerMcpClient.ts";
import { descriptorOf } from "../../../peer/PeerLinks.testkit.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectEnrichmentService from "../../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as OrchestratorMcp from "../../OrchestratorMcpService.ts";
import * as CaptainHandlers from "./handlers.ts";
import { CaptainToolkit } from "./tools.ts";

const here = descriptorOf("desk", "Desk");
const there = descriptorOf("build", "Build Mac");
const originalProject = ProjectId.make("initial");
const remoteProject = ProjectId.make("remote-project");
const captain = {
  id: CaptainId.make("duet"),
  primaryThreadId: ThreadId.make("captain:duet:0"),
  name: "Duet",
  role: "Coordinator",
  instructions: "",
  reportPolicy: "context",
  coordinatorOnly: false,
  kind: "duet",
  avatar: { preset: "compass", color: "violet" },
  earlierThreadIds: [],
  scopedProjectIds: [originalProject],
  createdAt: "2026-11-24T12:00:00.000Z",
  updatedAt: "2026-11-24T12:00:00.000Z",
  archivedAt: null,
} satisfies Captain;
const codex = ProviderInstanceId.make("codex");
const caller = {
  environmentId: here.environmentId,
  requestNamespace: "primary",
  capabilities: new Set<"orchestration">(["orchestration"]),
  issuedAt: 0,
  captain: true,
  thread: {
    providerInstanceId: codex,
    threadId: captain.primaryThreadId,
    providerSessionId: "provider-session-test",
  },
  client: undefined,
} satisfies McpInvocationContext.McpInvocationScope;
const remoteRepository = "https://github.com/acme/sample";
const remoteRepositoryKey = "github.com/acme/sample";
const decodeResult = Schema.decodeUnknownEffect(
  CaptainToolkit.tools.duet_project_provision.successSchema,
);

const withFixtures = <A, E>(
  test: (services: Effect.Success<ReturnType<typeof fixture>>) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-duet-provision-" });
      const path = yield* Path.Path;
      const workspaceParent = yield* fs.realPath(root);
      const state = {
        remoteExists: false,
        loseForgeReply: false,
        forgeCalls: [] as Array<{ readonly recoverOnly: boolean; readonly id: string }>,
        linkedAccess: "full-access" as "full-access" | "read-only",
        linkedEnabled: true,
        linkedRevision: 1,
        linkedRegistered: true,
        linkedRepository: remoteRepositoryKey,
        linkedOwner: null as null | { environmentId: EnvironmentId; captainId: CaptainId },
        sourceProjectId: ProjectId.make("local-project"),
      };
      const provider = fakeSourceControlProvider("github", {
        createRepository: (input) =>
          Effect.gen(function* () {
            expect(input.repository).toBe(remoteRepository);
            expect(input.visibility).toBe("private");
            const request = input.provisioning!;
            const previous = state.forgeCalls.at(-1);
            state.forgeCalls.push(request);
            if (request.recoverOnly) {
              expect(state.remoteExists).toBe(true);
              expect(request.id).toBe(previous?.id);
            } else {
              expect(state.remoteExists).toBe(false);
              state.remoteExists = true;
            }
            if (state.loseForgeReply) {
              state.loseForgeReply = false;
              return yield* new SourceControlProviderError({
                provider: provider.kind,
                operation: "createRepository",
                cwd: input.cwd,
                detail: "reply lost",
              });
            }
            return {
              nameWithOwner: "acme/sample",
              url: remoteRepository,
              sshUrl: "git@github.com:acme/sample.git",
            };
          }),
      });
      const layer = McpHttpServer.toolkitRegistration(CaptainToolkit, CaptainHandlers.layer).pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(Layer.mock(OrchestratorMcp.OrchestratorMcpService)({})),
        Layer.provide(liveThreadsLayer),
        Layer.provideMerge(McpProviderSessions.layer),
        Layer.provideMerge(DuetProjectProvisioning.layer),
        Layer.provideMerge(
          Layer.merge(CaptainStore.layer, Layer.mock(CaptainService.CaptainService)({})),
        ),
        Layer.provideMerge(
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: root,
            isScratchProject: () => Effect.succeed(false),
          }),
        ),
        Layer.provideMerge(RuntimeLayer.layerProjectService),
        Layer.provideMerge(ProjectEnrichmentService.layer),
        Layer.provideMerge(RepositoryIdentityResolver.layer),
        Layer.provideMerge(
          Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
            resolvePath: () => Effect.succeed(null),
            invalidate: () => Effect.void,
          }),
        ),
        Layer.provideMerge(WorkspacePaths.layer),
        Layer.provideMerge(GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer))),
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.provideMerge(ServerSettings.layerTest()),
        Layer.provideMerge(ServerConfig.layerTest(path.join(root, "state"), root)),
        Layer.provideMerge(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(here.environmentId),
            getDescriptor: Effect.succeed(here),
          }),
        ),
        Layer.provideMerge(
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            get: () => Effect.succeed(provider),
            resolveLink: () => Effect.undefined,
          }),
        ),
        Layer.provideMerge(
          Layer.mock(PeerLinks.PeerLinks)({
            enabled: Effect.sync(() => state.linkedEnabled),
            resolve: () =>
              Effect.sync(() => ({
                link: {
                  environmentId: there.environmentId,
                  label: there.label,
                  urls: ["http://127.0.0.1:3010"],
                  access: state.linkedAccess,
                  linkedAt: DateTime.makeUnsafe("2026-01-01"),
                  expiresAt: DateTime.makeUnsafe("2027-01-01"),
                  lastReachedAt: null,
                  lastError: null,
                },
                url: "http://127.0.0.1:3010",
                token: "test-link",
                capabilities: { repositoryIdentity: true, fleetProjectOwnership: true },
                descriptor: there,
              })),
          }),
        ),
        Layer.provideMerge(
          Layer.mock(PeerMcpClient.PeerMcpClient)({
            call: ({ tool, arguments: input, success }) =>
              Effect.gen(function* () {
                expect(tool).toBe("fleet_project_probe");
                const fleetProjectId = fleetProjectIdForProject(
                  here.environmentId,
                  state.sourceProjectId,
                );
                expect(input).toMatchObject({ projectId: remoteProject });
                const result = {
                  project: {
                    projectId: remoteProject,
                    fleetProjectId: state.linkedRegistered
                      ? fleetProjectId
                      : fleetProjectIdForProject(there.environmentId, remoteProject),
                    revision: state.linkedRevision,
                    replicaOf: state.linkedRegistered
                      ? { environmentId: here.environmentId, projectId: state.sourceProjectId }
                      : null,
                    owner: state.linkedOwner,
                    ownerStatus: state.linkedRegistered ? "replica" : "unassigned",
                    candidateCaptainIds: [],
                    transfer: null,
                    title: "Linked checkout",
                    updatedAt: captain.updatedAt,
                  },
                  ambiguous: false,
                  activeDuet: false,
                  workspace: {
                    baseRevision: null,
                    repository: {
                      workspaceRoot: "/test/build/sample",
                      repositoryKey: state.linkedRepository,
                    },
                  },
                  iosSimulatorSdk: null,
                } satisfies typeof FleetProjectProbeResult.Type;
                return yield* Schema.decodeEffect(success)(result).pipe(Effect.orDie);
              }),
          }),
        ),
      );
      return yield* fixture(workspaceParent, state).pipe(
        Effect.flatMap(test),
        Effect.provide(layer),
      );
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const fixture = Effect.fn("ProjectProvisionTest.fixture")(function* (
  root: string,
  state: {
    remoteExists: boolean;
    loseForgeReply: boolean;
    forgeCalls: Array<{ readonly recoverOnly: boolean; readonly id: string }>;
    linkedAccess: "full-access" | "read-only";
    linkedEnabled: boolean;
    linkedRevision: number;
    linkedRegistered: boolean;
    linkedRepository: string;
    linkedOwner: null | { environmentId: EnvironmentId; captainId: CaptainId };
    sourceProjectId: ProjectId;
  },
) {
  const mcp = yield* McpServer.McpServer;
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const captains = yield* CaptainStore.CaptainStore;
  const projects = yield* ProjectService.ProjectService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  yield* captains.save(captain);
  yield* sessions.showsApprovalRequests(codex);

  const asks = yield* Queue.unbounded<{
    readonly message: string;
    readonly answer: Deferred.Deferred<"accept" | "decline">;
  }>();
  const clientInfo = { name: "provision-test", version: "1" };
  const clientCapabilities = new McpSchema.ClientCapabilities({ elicitation: { form: {} } });
  const client = McpSchema.McpServerClient.of({
    clientId: 1,
    protocolVersion: "2025-06-18",
    clientInfo,
    clientCapabilities,
    initializePayload: {
      protocolVersion: "2025-06-18",
      capabilities: clientCapabilities,
      clientInfo,
    },
    getClient: Effect.succeed({
      elicit: ({ message }: { readonly message: string }) =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<"accept" | "decline">();
          yield* Queue.offer(asks, { message, answer });
          return { action: yield* Deferred.await(answer), content: {} };
        }),
    } as never),
  });
  const call = (
    input: DuetProjectProvisionInput,
    as: McpInvocationContext.McpInvocationScope = caller,
  ) =>
    mcp.callTool({ name: "duet_project_provision", arguments: input }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, as),
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provideService(McpSchema.McpRequestContext, {
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities,
      }),
    );
  const prepare = Effect.fn("ProjectProvisionTest.prepare")(function* (
    input: DuetProjectProvisionInput,
    as: McpInvocationContext.McpInvocationScope = caller,
  ) {
    const result = yield* call(input, as).pipe(Effect.forkChild);
    const request = yield* Effect.raceFirst(
      Queue.take(asks),
      Fiber.join(result).pipe(
        Effect.flatMap((reply) => Effect.die({ message: "Expected an approval prompt", reply })),
      ),
    );
    return { ...request, result };
  });
  const reply = Effect.fn("ProjectProvisionTest.reply")(function* (
    approval: Effect.Success<ReturnType<typeof prepare>>,
    action: "accept" | "decline" = "accept",
    verified = true,
  ) {
    if (verified) {
      yield* sessions.answerApprovalRequests(
        captain.primaryThreadId,
        approval.message,
        action === "accept",
      );
    }
    yield* Deferred.succeed(approval.answer, action);
    return yield* Fiber.join(approval.result);
  });
  const gitCommand = (workspaceRoot: string, ...args: string[]) =>
    git.execute({ cwd: workspaceRoot, args, operation: "project-provision-test" });
  const existingCheckout = Effect.fn("ProjectProvisionTest.existingCheckout")(function* (
    name: string,
  ) {
    const workspaceRoot = path.join(root, name);
    yield* fs.makeDirectory(workspaceRoot);
    yield* gitCommand(workspaceRoot, "init", "--template=");
    yield* gitCommand(workspaceRoot, "remote", "add", "origin", `${remoteRepository}.git`);
    return workspaceRoot;
  });
  const existingProject = Effect.fn("ProjectProvisionTest.existingProject")(function* (
    name: string,
  ) {
    const workspaceRoot = yield* existingCheckout(name);
    const id = ProjectId.make(name);
    return yield* projects.create({
      projectId: id,
      commandId: CommandId.make(name),
      title: name,
      workspaceRoot,
    });
  });
  const assertScoped = Effect.fn("ProjectProvisionTest.assertScoped")(function* (
    projectId: ProjectId,
  ) {
    const profile = yield* captains.requireCaptain(captain.id);
    expect(profile.scopedProjectIds).toEqual([originalProject, projectId]);
    const [fleet] = yield* captains.listFleetProjects(here.environmentId, projectId);
    expect(fleet?.owner).toEqual({ environmentId: here.environmentId, captainId: captain.id });
    expect(
      yield* captainDelegationProject({
        captain: profile,
        currentProjectId: originalProject,
        requestedProjectId: projectId,
      }),
    ).toBe(projectId);
  });
  return {
    fs,
    path,
    gitCommand,
    root,
    state,
    captains,
    projects,
    sessions,
    prepare,
    reply,
    call,
    existingCheckout,
    existingProject,
    assertScoped,
  };
});

it.effect("requires the app's exact approval before registering and scoping a checkout", () =>
  withFixtures(({ existingCheckout, prepare, reply, call, projects, assertScoped }) =>
    Effect.gen(function* () {
      const workspaceRoot = yield* existingCheckout("checkout");
      const input = {
        clientRequestId: "register",
        operation: { type: "register_checkout", title: "Sample", workspaceRoot },
      } as const;
      const unverified = yield* prepare(input);
      expect(unverified.message).toContain(workspaceRoot);
      expect(unverified.message).toContain(remoteRepositoryKey);
      expect(yield* reply(unverified, "accept", false)).toMatchObject({ isError: true });
      assert.isTrue(Option.isNone(yield* projects.getByWorkspaceRoot(workspaceRoot)));
      const denied = yield* prepare(input);
      expect(yield* reply(denied, "decline")).toMatchObject({ isError: true });
      assert.isTrue(Option.isNone(yield* projects.getByWorkspaceRoot(workspaceRoot)));

      const approved = yield* prepare(input);
      const result = yield* reply(approved);
      const granted = yield* decodeResult(result.structuredContent);
      expect(granted.workspaceRoot).toBe(workspaceRoot);
      expect(Option.getOrThrow(yield* projects.getById(granted.projectId)).title).toBe("Sample");
      yield* assertScoped(granted.projectId);
      expect((yield* call(input)).structuredContent).toEqual(granted);
    }),
  ),
);

it.effect(
  "creates one usable local repo under concurrent calls and never regrants a revoked scope",
  () =>
    withFixtures(({ root, path, fs, prepare, reply, call, gitCommand, captains, assertScoped }) =>
      Effect.gen(function* () {
        const workspaceRoot = path.join(root, "new");
        const input = {
          clientRequestId: "local",
          operation: { type: "create_local", title: "New project", workspaceRoot },
        } as const;
        const approval = yield* prepare(input);
        expect(yield* fs.exists(workspaceRoot)).toBe(false);
        const results = yield* Effect.all([reply(approval), call(input)], {
          concurrency: 2,
        });
        const grant = yield* decodeResult(results[0].structuredContent);
        expect(results[1].structuredContent).toEqual(grant);
        expect((yield* gitCommand(workspaceRoot, "rev-parse", "HEAD")).stdout.trim()).toMatch(
          /^[0-9a-f]{40}$/,
        );
        yield* assertScoped(grant.projectId);
        expect(
          yield* call({ ...input, operation: { ...input.operation, title: "Changed" } }),
        ).toMatchObject({ isError: true });
        const profile = yield* captains.requireCaptain(captain.id);
        yield* captains.save({ ...profile, scopedProjectIds: [originalProject] });
        expect(yield* call(input)).toMatchObject({ isError: true });
        expect((yield* captains.requireCaptain(captain.id)).scopedProjectIds).toEqual([
          originalProject,
        ]);
      }),
    ),
);

it.effect("rechecks a thread credential after the person approves", () =>
  withFixtures(({ existingProject, prepare, reply, captains }) =>
    Effect.gen(function* () {
      const existing = yield* existingProject("existing");
      let credentialIsLive = true;
      const input = {
        clientRequestId: "revoked-credential",
        operation: { type: "use_registered", projectId: existing.id },
      } as const;
      const approval = yield* prepare(input, {
        ...caller,
        threadCredentialIsLive: Effect.sync(() => credentialIsLive),
      });
      credentialIsLive = false;
      expect(yield* reply(approval)).toMatchObject({ isError: true });
      expect((yield* captains.requireCaptain(captain.id)).scopedProjectIds).toEqual([
        originalProject,
      ]);
      expect(yield* captains.listFleetProjects(here.environmentId, existing.id)).toEqual([]);
    }),
  ),
);

it.effect("refuses a competing Duet scope and callers that cannot speak for the primary", () =>
  withFixtures(({ existingProject, prepare, reply, call, captains }) =>
    Effect.gen(function* () {
      const existing = yield* existingProject("already-registered");
      const input = {
        clientRequestId: "grant",
        operation: { type: "use_registered", projectId: existing.id },
      } as const;
      const approval = yield* prepare(input);
      const rival = {
        ...captain,
        id: CaptainId.make("rival"),
        primaryThreadId: ThreadId.make("captain:rival:0"),
        scopedProjectIds: [existing.id],
      };
      yield* captains.save(rival);
      expect(yield* reply(approval)).toMatchObject({ isError: true });
      expect((yield* captains.requireCaptain(captain.id)).scopedProjectIds).toEqual([
        originalProject,
      ]);
      const unknown = ThreadId.make("captain:duet:old");
      const invalidCallers: ReadonlyArray<McpInvocationContext.McpInvocationScope> = [
        { ...caller, thread: { ...caller.thread, subagent: true } },
        { ...caller, thread: { ...caller.thread, threadId: unknown } },
        {
          ...caller,
          thread: undefined,
          client: {
            sessionId: "link",
            label: "peer",
            access: "full-access",
            linked: true,
            senderThread: {
              environmentId: there.environmentId,
              threadId: captain.primaryThreadId,
              title: "Duet",
            },
            senderCaptainKind: "duet",
          },
        },
      ];
      for (const as of invalidCallers) {
        const result = yield* Effect.result(call(input, as));
        expect(
          result._tag === "Failure" || ("isError" in result.success && result.success.isError),
        ).toBe(true);
      }
    }),
  ),
);

it.effect.each([true, false])(
  "rechecks linked access and accepts the same repository (explicit replica: %s)",
  (registered) =>
    withFixtures(({ existingProject, prepare, reply, call, state, assertScoped }) =>
      Effect.gen(function* () {
        const existing = yield* existingProject("local-project");
        state.sourceProjectId = existing.id;
        state.linkedRegistered = registered;
        const input = {
          clientRequestId: "linked",
          operation: {
            type: "use_registered",
            projectId: existing.id,
            linkedWorkspace: { environmentId: there.environmentId, projectId: remoteProject },
          },
        } as const;
        const approved = yield* prepare(input);
        expect(approved.message).toContain("/test/build/sample");
        state.linkedAccess = "read-only";
        expect(yield* reply(approved)).toMatchObject({ isError: true });
        state.linkedAccess = "full-access";
        state.linkedRepository = "github.com/acme/different";
        expect(yield* call(input)).toMatchObject({ isError: true });
        state.linkedRepository = remoteRepositoryKey;
        state.linkedOwner = {
          environmentId: there.environmentId,
          captainId: CaptainId.make("other-duet"),
        };
        expect(yield* call(input)).toMatchObject({ isError: true });
        state.linkedOwner = null;
        const allowed = yield* decodeResult((yield* call(input)).structuredContent);
        expect(allowed.linkedWorkspace).toEqual({
          environmentId: there.environmentId,
          projectId: remoteProject,
          fleetProjectId: fleetProjectIdForProject(here.environmentId, existing.id),
        });
        yield* assertScoped(existing.id);
      }),
    ),
);

it.effect("recovers remote creation after a lost reply without a duplicate forge write", () =>
  withFixtures(
    ({ call, prepare, reply, state, path, root, fs, gitCommand, assertScoped, sessions }) =>
      Effect.gen(function* () {
        const workspaceRoot = path.join(root, "forge");
        const input = {
          clientRequestId: "forge",
          operation: {
            type: "create_github",
            title: "Sample",
            workspaceRoot,
            owner: "acme",
            repository: "sample",
            visibility: "private",
          },
        } as const;
        const approval = yield* prepare(input);
        const recorded = yield* sessions.findApprovalRequest(
          captain.primaryThreadId,
          approval.message,
        );
        expect(recorded?.requiresSourceControlWrite).toBe(true);
        expect(approval.message).toContain(`private GitHub repository at ${remoteRepository}`);
        expect(state.forgeCalls).toHaveLength(0);
        state.loseForgeReply = true;
        expect(yield* reply(approval)).toMatchObject({ isError: true });
        expect(state.remoteExists).toBe(true);
        expect(yield* fs.exists(workspaceRoot)).toBe(false);
        const [first, second] = yield* Effect.all([call(input), call(input)], { concurrency: 2 });
        const grant = yield* decodeResult(first.structuredContent);
        expect(second.structuredContent).toEqual(grant);
        expect(grant.repositoryUrl).toBe(remoteRepository);
        expect(state.forgeCalls.map(({ recoverOnly }) => recoverOnly)).toEqual([false, true]);
        expect(
          (yield* gitCommand(workspaceRoot, "remote", "get-url", "origin")).stdout.trim(),
        ).toBe(`${remoteRepository}.git`);
        yield* assertScoped(grant.projectId);
      }),
  ),
);
