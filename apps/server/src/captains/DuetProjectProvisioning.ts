import {
  CaptainError,
  CommandId,
  DuetProjectProvisionInput,
  DuetProjectProvisionResult,
  EnvironmentId,
  fleetProjectIdForProject,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  type Captain,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CaptainStore from "./CaptainStore.ts";
import { readPeerFleetProject } from "./fleetProjectProbe.ts";
import { soloRepositoryMatch } from "./captainDelegation.ts";

type Operation = DuetProjectProvisionInput["operation"];
type CreatedRepository = Extract<Operation, { type: "create_github" }>;
const githubUrl = (input: CreatedRepository) =>
  `https://github.com/${input.owner}/${input.repository}`;

const LinkedWorkspace = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  workspaceRoot: Schema.String,
  repositoryKey: Schema.String,
  repositoryScope: Schema.optionalKey(Schema.String),
  revision: Schema.Number,
});
const Plan = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  workspaceRoot: Schema.String,
  registeredRoot: Schema.String,
  directoryIdentity: Schema.NullOr(Schema.String),
  gitIdentity: Schema.NullOr(Schema.String),
  repositoryKey: Schema.NullOr(Schema.String),
  ownerRevision: Schema.optionalKey(Schema.Number),
  linkedWorkspace: Schema.optionalKey(LinkedWorkspace),
});
type Plan = typeof Plan.Type;
const planJson = Schema.fromJsonString(Plan);
const encodePlan = Schema.encodeEffect(planJson);
const decodePlan = Schema.decodeEffect(planJson);

interface Receipt {
  readonly id: string;
  readonly fingerprint: string;
  readonly approved_plan: string;
  readonly directory_identity: string | null;
  readonly forge_started: 0 | 1;
  readonly completed: 0 | 1;
}

const invalid = (message: string) => new CaptainError({ code: "invalid_request", message });
const conflict = (message: string) => new CaptainError({ code: "conflict", message });
const unavailable = (message: string) => new CaptainError({ code: "unavailable", message });
const changed = conflict(
  "The approved project or destination changed. Start a new request after reviewing it.",
);
const approvalDenied = new CaptainError({
  code: "locked",
  message: "The person did not approve this exact project operation.",
});

const comparePath = (left: string, right: string) =>
  normalizeProjectPathForComparison(left) === normalizeProjectPathForComparison(right);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const captains = yield* CaptainStore.CaptainStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const projects = yield* ProjectService.ProjectService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const repositories = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const providers = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  const peers = yield* Effect.serviceOption(PeerMcpClient.PeerMcpClient);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const crypto = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const locks = yield* KeyedLock.make<string>();
  const workspaceLocks = yield* KeyedLock.make<string>();

  const digest = (value: unknown) =>
    crypto
      .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(value)))
      .pipe(Effect.map(Hex.encode), Effect.orDie);

  const directoryIdentity = Effect.fn("DuetProjectProvisioning.directoryIdentity")(function* (
    workspaceRoot: string,
  ) {
    const stat = yield* fs.lstat(workspaceRoot);
    if (stat.type !== "Directory" || Option.isNone(stat.ino)) {
      return yield* invalid("The workspace must be a directory with a verifiable identity.");
    }
    return `${stat.dev}:${stat.ino.value}:${Option.getOrUndefined(stat.birthtime)?.getTime() ?? ""}`;
  });

  const gitIdentity = Effect.fn("DuetProjectProvisioning.gitIdentity")(function* (
    workspaceRoot: string,
  ) {
    const result = yield* git.execute({
      cwd: workspaceRoot,
      operation: "DuetProjectProvisioning.gitIdentity",
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir", "--is-inside-work-tree"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    });
    if (result.exitCode !== 0) return null;
    const [common, inside] = result.stdout.trim().split(/\r?\n/);
    if (common === undefined || inside !== "true" || !path.isAbsolute(common)) {
      return yield* invalid("Choose a Git checkout with a working tree.");
    }
    const directory = yield* fs.realPath(common);
    return yield* directoryIdentity(directory);
  });

  const authorizeLinkedWorkspace = Effect.fn("DuetProjectProvisioning.authorizeLinkedWorkspace")(
    function* (
      target: Pick<typeof LinkedWorkspace.Type, "environmentId" | "projectId">,
      sourceProjectId: ProjectId,
      sourceRepository: { readonly repositoryKey: string; readonly repositoryScope?: string },
    ) {
      const denied = new CaptainError({
        code: "locked",
        message:
          "The linked workspace must be an available, writable Fleet replica of this exact project.",
      });
      if (
        target.environmentId === environmentId ||
        Option.isNone(links) ||
        Option.isNone(peers) ||
        !(yield* links.value.enabled)
      )
        return yield* denied;
      const resolved = yield* links.value
        .resolve(target.environmentId)
        .pipe(Effect.mapError(() => denied));
      if (
        resolved.link.access === "read-only" ||
        resolved.capabilities.fleetProjectOwnership !== true
      ) {
        return yield* denied;
      }
      const { project, workspace } = yield* readPeerFleetProject(
        peers.value,
        target.environmentId,
        {
          projectId: target.projectId,
          fleetProjectId: fleetProjectIdForProject(environmentId, sourceProjectId),
          verifyWorkspace: true,
          verifyRepository: true,
        },
      ).pipe(Effect.mapError(() => denied));
      const repository = workspace?.repository;
      if (
        project?.replicaOf?.environmentId !== environmentId ||
        project.replicaOf.projectId !== sourceProjectId ||
        project.projectId !== target.projectId ||
        project.owner !== null ||
        repository == null ||
        repository.repositoryKey !== sourceRepository.repositoryKey ||
        repository.repositoryScope !== sourceRepository.repositoryScope
      )
        return yield* denied;
      return {
        environmentId: target.environmentId,
        projectId: target.projectId,
        workspaceRoot: repository.workspaceRoot,
        repositoryKey: repository.repositoryKey,
        ...(repository.repositoryScope === undefined
          ? {}
          : { repositoryScope: repository.repositoryScope }),
        revision: project.revision,
      };
    },
  );

  const assertWorkspaceAvailable = Effect.fn("DuetProjectProvisioning.assertWorkspaceAvailable")(
    function* (input: {
      readonly workspaceRoot: string;
      readonly projectId: ProjectId;
      readonly captainId: Captain["id"];
      readonly gitIdentity: string | null;
    }) {
      const { workspaceRoot, projectId, captainId } = input;
      const inside = (root: string, child: string) => {
        const relative = path.relative(root, child);
        return (
          relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
        );
      };
      const shells = yield* projects.listShells();
      const conflicts = yield* Effect.filter(
        shells.filter((project) => project.id !== projectId),
        (project) =>
          Effect.gen(function* () {
            const registered = yield* fs.realPath(project.workspaceRoot).pipe(
              Effect.catchIf(
                (error) => error.reason._tag === "NotFound",
                () => Effect.succeed(null),
              ),
            );
            const registeredRoot = registered ?? project.workspaceRoot;
            if (comparePath(registeredRoot, workspaceRoot)) return true;
            if (
              input.gitIdentity === null &&
              !inside(workspaceRoot, registeredRoot) &&
              !inside(registeredRoot, workspaceRoot)
            )
              return false;
            const [fleet] = yield* captains.listFleetProjects(environmentId, project.id);
            const owner = fleet?.owner;
            if (
              !(yield* captains.hasCompetingProjectCoverage(project.id, captainId)) &&
              fleet?.replicaOf == null &&
              (owner == null ||
                (owner.captainId === captainId && owner.environmentId === environmentId))
            )
              return false;
            return (
              inside(workspaceRoot, registeredRoot) ||
              inside(registeredRoot, workspaceRoot) ||
              (registered !== null &&
                input.gitIdentity !== null &&
                (yield* gitIdentity(registered)) === input.gitIdentity)
            );
          }),
        { concurrency: 4 },
      );
      if (conflicts.length > 0) {
        return yield* conflict(
          "The workspace overlaps a registered project or another Duet's checkout. Review the project's scope and Fleet ownership.",
        );
      }
    },
  );

  const plan = Effect.fn("DuetProjectProvisioning.plan")(function* (
    operation: Operation,
    captain: Captain,
    newProjectId: ProjectId,
  ) {
    const registered =
      operation.type === "use_registered"
        ? Option.getOrUndefined(yield* projects.getById(operation.projectId))
        : undefined;
    if (operation.type === "use_registered" && registered === undefined) {
      return yield* invalid("Choose an existing active project.");
    }
    const projectId = registered?.id ?? newProjectId;
    if (registered !== undefined && (yield* folders.isScratchProject(projectId))) {
      return yield* invalid("Scratch cannot be added to a Duet's scope.");
    }
    const requested =
      operation.type === "use_registered" ? registered!.workspaceRoot : operation.workspaceRoot;
    if (!path.isAbsolute(requested) || /[\x00-\x1f\x7f]/u.test(requested)) {
      return yield* invalid("Provide an absolute workspace path without control characters.");
    }
    const creates = operation.type === "create_local" || operation.type === "create_github";
    const workspaceRoot = creates
      ? path.join(
          yield* fs.realPath(path.dirname(path.resolve(requested))),
          path.basename(path.resolve(requested)),
        )
      : yield* fs.realPath(requested);
    const homeRoot = yield* fs.realPath(home);
    const relativeHome = path.relative(workspaceRoot, homeRoot);
    if (
      workspaceRoot === path.parse(workspaceRoot).root ||
      relativeHome === "" ||
      (relativeHome !== ".." &&
        !relativeHome.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativeHome))
    ) {
      return yield* invalid(
        "Choose a project directory below the home directory or a separate project directory.",
      );
    }
    if (creates && (yield* fs.exists(workspaceRoot))) {
      return yield* conflict("Choose a new directory for repository creation.");
    }
    const workspaceIdentity = creates
      ? yield* directoryIdentity(path.dirname(workspaceRoot))
      : yield* directoryIdentity(workspaceRoot);
    const checkoutIdentity = creates ? null : yield* gitIdentity(workspaceRoot);
    yield* assertWorkspaceAvailable({
      workspaceRoot,
      projectId,
      captainId: captain.id,
      gitIdentity: checkoutIdentity,
    });
    if (operation.type === "register_checkout") {
      if (checkoutIdentity === null)
        return yield* invalid("Choose an existing Git checkout to register.");
      const topLevel = yield* git.execute({
        cwd: workspaceRoot,
        operation: "DuetProjectProvisioning.checkoutRoot",
        args: ["rev-parse", "--show-toplevel"],
        timeoutMs: 5_000,
      });
      if ((yield* fs.realPath(topLevel.stdout.trim())) !== workspaceRoot) {
        return yield* invalid(
          "Register the Git checkout root. Add a nested project in the app first.",
        );
      }
    }
    if (creates && (yield* gitIdentity(path.dirname(workspaceRoot))) !== null) {
      return yield* invalid("Choose a directory outside an existing Git checkout.");
    }
    const repository = creates
      ? undefined
      : yield* soloRepositoryMatch(workspaceRoot, repositories, path);
    const registeredRoot = registered?.workspaceRoot ?? workspaceRoot;
    const ownership =
      registered === undefined
        ? undefined
        : (yield* captains.checkProjectProvision({
            captainId: captain.id,
            threadId: captain.primaryThreadId,
            environmentId,
            projectId,
            workspaceRoot: registeredRoot,
          })).project;
    let linkedWorkspace;
    if (operation.type === "use_registered" && operation.linkedWorkspace !== undefined) {
      if (repository === undefined) {
        return yield* invalid("Linked execution requires a registered checkout with a Git remote.");
      }
      linkedWorkspace = yield* authorizeLinkedWorkspace(
        operation.linkedWorkspace,
        projectId,
        repository,
      );
    }
    return {
      environmentId,
      threadId: captain.primaryThreadId,
      projectId,
      title: operation.type === "use_registered" ? registered!.title : operation.title,
      workspaceRoot,
      registeredRoot,
      directoryIdentity: workspaceIdentity,
      gitIdentity: checkoutIdentity,
      repositoryKey: repository?.repositoryKey ?? null,
      ...(registered === undefined ? {} : { ownerRevision: ownership?.revision ?? 0 }),
      ...(linkedWorkspace === undefined ? {} : { linkedWorkspace }),
    } satisfies Plan;
  });

  const approvalMessage = (
    operation: Operation,
    approved: Plan,
    captain: Captain,
    label: string,
    state: string,
  ) => {
    const target = `${JSON.stringify(approved.workspaceRoot)} on ${JSON.stringify(label)} (${environmentId})`;
    const project = `${JSON.stringify(approved.title)} [${approved.projectId}]`;
    const action =
      operation.type === "use_registered"
        ? `Grant access to registered project ${project} at ${target}.`
        : operation.type === "register_checkout"
          ? `Register the checkout at ${target} as ${project} and grant access.`
          : operation.type === "create_github"
            ? `Create an empty ${operation.visibility} GitHub repository at ${githubUrl(operation)}, set it as origin for a new Git checkout at ${target}, make an empty local commit, and grant access to ${project}. GitHub will keep a request identifier in the description for recovery. No commits will be pushed.`
            : `Create a Git repository with an empty initial commit at ${target}, register it as ${project}, and grant access.`;
    const linked = approved.linkedWorkspace;
    return [
      `Allow ${JSON.stringify(captain.name)} [${captain.id}] to add this one project to its Duet workspace scope and own it in Fleet?`,
      action,
      ...(approved.repositoryKey === null
        ? []
        : [`Repository: ${JSON.stringify(approved.repositoryKey)}.`]),
      ...(linked === undefined
        ? []
        : [
            `Linked workspace: ${JSON.stringify(linked.workspaceRoot)} [${linked.projectId}] on ${linked.environmentId}.`,
          ]),
      `Request ${state.slice(-16)}.`,
    ].join("\n\n");
  };

  const receipts = sql`SELECT id, fingerprint, approved_plan, directory_identity, forge_started, completed
    FROM duet_project_provisioning`;

  const execute = Effect.fn("DuetProjectProvisioning.execute")(function* <R>(
    operation: Operation,
    approved: Plan,
    receipt: Receipt,
    captain: Captain,
    recheckCaller: Effect.Effect<unknown, CaptainError, R>,
  ) {
    const { workspaceRoot, projectId } = approved;
    const scopeInput = {
      environmentId,
      captainId: captain.id,
      threadId: approved.threadId,
      projectId,
      workspaceRoot: approved.registeredRoot,
    };
    const remoteUrl = operation.type === "create_github" ? githubUrl(operation) : undefined;
    const creates = operation.type === "create_local" || operation.type === "create_github";
    yield* recheckCaller;
    if (approved.linkedWorkspace !== undefined) {
      const current = yield* authorizeLinkedWorkspace(
        approved.linkedWorkspace,
        projectId,
        approved.linkedWorkspace,
      );
      if (
        current.workspaceRoot !== approved.linkedWorkspace.workspaceRoot ||
        current.revision !== approved.linkedWorkspace.revision
      )
        return yield* changed;
    }
    if (receipt.completed === 0) {
      const workspaceFence = {
        workspaceRoot,
        projectId,
        captainId: captain.id,
        gitIdentity: approved.gitIdentity,
      };
      yield* assertWorkspaceAvailable(workspaceFence);
      let expectedDirectory = approved.directoryIdentity;
      if (creates) {
        if (
          (yield* fs.realPath(path.dirname(workspaceRoot))) !== path.dirname(workspaceRoot) ||
          (yield* directoryIdentity(path.dirname(workspaceRoot))) !== approved.directoryIdentity
        )
          return yield* changed;
        if (receipt.directory_identity === null && (yield* fs.exists(workspaceRoot)))
          return yield* changed;
        if (operation.type === "create_github") {
          const provider = yield* providers
            .get(SourceControlProviderKind.make("github"))
            .pipe(Effect.mapError(() => unavailable("GitHub is unavailable in this environment.")));
          yield* recheckCaller;
          yield* sql`UPDATE duet_project_provisioning SET forge_started = 1 WHERE id = ${receipt.id}`;
          const remote = yield* provider
            .createRepository({
              cwd: path.dirname(workspaceRoot),
              repository: githubUrl(operation),
              visibility: operation.visibility,
              provisioning: { id: receipt.id, recoverOnly: receipt.forge_started === 1 },
            })
            .pipe(
              Effect.mapError(() =>
                unavailable(
                  "GitHub could not confirm this exact repository. Retrying this request can recover a repository it already created.",
                ),
              ),
            );
          if (remote.url.toLowerCase() !== remoteUrl?.toLowerCase()) return yield* changed;
        }
        yield* recheckCaller;
        const claimedDirectory =
          receipt.directory_identity ??
          (yield* Effect.gen(function* () {
            yield* fs.makeDirectory(workspaceRoot, { recursive: false });
            const identity = yield* directoryIdentity(workspaceRoot);
            yield* sql`UPDATE duet_project_provisioning SET directory_identity = ${identity} WHERE id = ${receipt.id}`;
            return identity;
          }).pipe(Effect.uninterruptible));
        expectedDirectory = claimedDirectory;
        if ((yield* directoryIdentity(workspaceRoot)) !== claimedDirectory) return yield* changed;
        const contents = yield* fs.readDirectory(workspaceRoot);
        if (contents.some((entry) => entry !== ".git")) return yield* changed;
        if (!contents.includes(".git")) {
          yield* git.execute({
            cwd: workspaceRoot,
            operation: "DuetProjectProvisioning.init",
            args: ["init", "--template="],
            timeoutMs: 10_000,
          });
        }
        if (
          (yield* fs.lstat(path.join(workspaceRoot, ".git"))).type !== "Directory" ||
          (yield* gitIdentity(workspaceRoot)) === null
        )
          return yield* changed;
        const head = yield* git.execute({
          cwd: workspaceRoot,
          operation: "DuetProjectProvisioning.readHead",
          args: ["rev-parse", "--verify", "HEAD"],
          allowNonZeroExit: true,
          timeoutMs: 5_000,
        });
        if (head.exitCode !== 0) {
          yield* git
            .execute({
              cwd: workspaceRoot,
              operation: "DuetProjectProvisioning.initialCommit",
              args: [
                "-c",
                "commit.gpgSign=false",
                "-c",
                "user.name=T3 Code",
                "-c",
                "user.email=t3code@localhost",
                "commit",
                "--allow-empty",
                "--no-verify",
                "--message",
                "Initial commit",
              ],
              timeoutMs: 10_000,
            })
            .pipe(Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "none" }));
        }
        const remotes = yield* git.execute({
          cwd: workspaceRoot,
          operation: "DuetProjectProvisioning.remotes",
          args: ["remote"],
          timeoutMs: 5_000,
        });
        if (remoteUrl !== undefined && remotes.stdout.trim() === "") {
          yield* git.execute({
            cwd: workspaceRoot,
            operation: "DuetProjectProvisioning.addOrigin",
            args: ["remote", "add", "origin", `${remoteUrl}.git`],
            timeoutMs: 5_000,
          });
        } else if (remoteUrl !== undefined && remotes.stdout.trim() === "origin") {
          const origin = yield* git.execute({
            cwd: workspaceRoot,
            operation: "DuetProjectProvisioning.readOrigin",
            args: ["config", "--local", "--get", "remote.origin.url"],
            timeoutMs: 5_000,
          });
          if (origin.stdout.trim() !== `${remoteUrl}.git`) return yield* changed;
        } else if (remotes.stdout.trim() !== "") return yield* changed;
      } else {
        const repository = yield* soloRepositoryMatch(workspaceRoot, repositories, path);
        if (
          (yield* fs.realPath(approved.registeredRoot)) !== workspaceRoot ||
          (yield* directoryIdentity(workspaceRoot)) !== approved.directoryIdentity ||
          (yield* gitIdentity(workspaceRoot)) !== approved.gitIdentity ||
          (repository?.repositoryKey ?? null) !== approved.repositoryKey
        )
          return yield* changed;
      }
      yield* recheckCaller;
      if (operation.type !== "use_registered") {
        const existing = Option.getOrUndefined(
          yield* projects.getById(projectId, { includeDeleted: true }),
        );
        if (existing === undefined) {
          yield* projects.create({
            projectId,
            commandId: CommandId.make(projectId),
            title: approved.title,
            workspaceRoot,
          });
        } else if (existing.deletedAt !== null || existing.workspaceRoot !== workspaceRoot) {
          return yield* changed;
        }
      }
      yield* captains.withProfileLock(
        Effect.gen(function* () {
          yield* assertWorkspaceAvailable(workspaceFence);
          if (
            (yield* fs.realPath(approved.registeredRoot)) !== workspaceRoot ||
            (yield* directoryIdentity(workspaceRoot)) !== expectedDirectory
          )
            return yield* changed;
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* recheckCaller;
              yield* captains.grantProvisionedProject({
                ...scopeInput,
                ...(approved.ownerRevision === undefined
                  ? {}
                  : { expectedRevision: approved.ownerRevision }),
              });
              yield* sql`UPDATE duet_project_provisioning SET completed = 1 WHERE id = ${receipt.id}`;
            }),
          );
        }),
      );
      yield* captains.notify(captain.id);
    }
    const { captain: current, project } = yield* captains.checkProjectProvision(scopeInput);
    if (
      !current.scopedProjectIds.includes(projectId) ||
      project?.owner?.captainId !== captain.id ||
      project.owner.environmentId !== environmentId
    )
      return yield* conflict(
        "The project is no longer in this Duet's scope. Submit a new request to grant access again.",
      );
    const linked = approved.linkedWorkspace;
    return {
      projectId,
      workspaceRoot,
      ...(remoteUrl === undefined ? {} : { repositoryUrl: remoteUrl }),
      ...(linked === undefined
        ? {}
        : {
            linkedWorkspace: {
              environmentId: linked.environmentId,
              projectId: linked.projectId,
              fleetProjectId: project.fleetProjectId,
            },
          }),
    } satisfies DuetProjectProvisionResult;
  });

  const provision = Effect.fn("DuetProjectProvisioning.provision")(
    function* <R>(
      input: DuetProjectProvisionInput,
      caller: { readonly captain: Captain; readonly approvalContext: readonly [string, string] },
      authorize: (input: {
        readonly state: string;
        readonly message: string;
        readonly requiresSourceControlWrite: boolean;
      }) => Effect.Effect<boolean, CaptainError>,
      recheckCaller: Effect.Effect<unknown, CaptainError, R>,
    ) {
      const { captain, approvalContext } = caller;
      const { clientRequestId, operation } = input;
      const requestKey = yield* digest([captain.id, clientRequestId]);
      const fingerprint = yield* digest(operation);
      return yield* locks.withLock(
        requestKey,
        Effect.gen(function* () {
          let [receipt] = yield* sql<Receipt>`${receipts}
        WHERE captain_id = ${captain.id} AND request_key = ${requestKey}
      `;
          if (receipt !== undefined && receipt.fingerprint !== fingerprint) {
            return yield* conflict(
              "This request ID belongs to a different operation. Use a new request ID.",
            );
          }
          const approved =
            receipt === undefined
              ? yield* plan(operation, captain, ProjectId.make(`duet-project:${requestKey}`))
              : yield* decodePlan(receipt.approved_plan);
          if (
            approved.threadId !== captain.primaryThreadId ||
            approved.environmentId !== environmentId
          ) {
            return yield* approvalDenied;
          }
          if (receipt === undefined) {
            const descriptor = yield* environment.getDescriptor;
            const encoded = yield* encodePlan(approved);
            const state = yield* digest([requestKey, fingerprint, encoded, approvalContext]);
            if (
              !(yield* authorize({
                state: `duet-project-provision:${state}`,
                message: approvalMessage(operation, approved, captain, descriptor.label, state),
                requiresSourceControlWrite: operation.type === "create_github",
              }))
            )
              return yield* approvalDenied;
            yield* recheckCaller;
            const id = yield* random.uuidV4();
            yield* sql`
          INSERT INTO duet_project_provisioning (id, captain_id, request_key, fingerprint, approved_plan)
          VALUES (${id}, ${captain.id}, ${requestKey}, ${fingerprint}, ${encoded})
        `;
            receipt = {
              id,
              fingerprint,
              approved_plan: encoded,
              directory_identity: null,
              forge_started: 0,
              completed: 0,
            };
          }
          return yield* workspaceLocks.withLock(
            approved.gitIdentity === null
              ? normalizeProjectPathForComparison(approved.workspaceRoot)
              : `git:${approved.gitIdentity}`,
            execute(operation, approved, receipt, captain, recheckCaller),
          );
        }),
      );
    },
    Effect.catchTags({
      PlatformError: () => unavailable("Could not verify or prepare the exact workspace path."),
      GitCommandError: () => unavailable("Git could not verify or initialize the exact checkout."),
      ProjectOperationError: () => unavailable("The project could not be registered or read."),
      ProjectConflictError: () => changed,
      ProjectInvalidError: (error) => invalid(error.message),
      ProjectNotFoundError: () => changed,
      ProjectNotEmptyError: () => changed,
      SqlError: CaptainStore.captainUnavailable,
      SchemaError: CaptainStore.captainUnavailable,
    }),
  );

  return { provision };
});

export class DuetProjectProvisioning extends Context.Service<
  DuetProjectProvisioning,
  Effect.Success<typeof make>
>()("t3/captains/DuetProjectProvisioning") {}

export const layer = Layer.effect(DuetProjectProvisioning, make);
