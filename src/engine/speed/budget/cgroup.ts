import { join } from "node:path";

export type CgroupPath =
  | { version: "v1"; limit: string; current: string }
  | { version: "v2"; limit: string; current: string };

export type CgroupPaths = readonly CgroupPath[];

type Membership = { version: CgroupPath["version"]; path: string };

type Mount = {
  version: CgroupPath["version"];
  root: string;
  point: string;
  visibleAncestor: boolean;
};

export function boundedAvailableKb(hostKb: number, cgroupKb: number | null) {
  if (cgroupKb === null) return hostKb;

  return Math.max(0, Math.min(hostKb, cgroupKb));
}

export async function cgroupAvailableKb(paths?: CgroupPaths) {
  const candidates = paths ?? (await defaultCgroupPaths());

  let smallest: number | null = null;

  for (const candidate of candidates) {
    const limit = await readNumber(candidate.limit);

    if (limit === null || (candidate.version === "v1" && limit > 1e15)) continue;

    const used = await readNumber(candidate.current);

    if (used === null) return 0;

    const available = Math.max(0, Math.floor((limit - used) / 1024));

    smallest = smallest === null ? available : Math.min(smallest, available);
  }

  return smallest;
}

export async function defaultCgroupPaths({
  membershipPath = "/proc/self/cgroup",
  mountInfoPath = "/proc/self/mountinfo",
}: {
  membershipPath?: string;
  mountInfoPath?: string;
} = {}) {
  const memberships = parseMemberships(await readProc(membershipPath));

  const mounts = parseMounts(await readProc(mountInfoPath));

  return memberships.flatMap((membership) =>
    mounts
      .filter((mount) => mount.version === membership.version)
      .flatMap((mount) => mountedPaths(membership, mount)),
  );
}

function parseMemberships(text: string) {
  const memberships: Membership[] = [];

  for (const line of text.split("\n")) {
    const match = /^(\d+):([^:]*):(.*)$/.exec(line);

    if (match === null) continue;

    const [, hierarchy, controllers, rawPath] = match;
    const path = normalizeCgroupPath(rawPath ?? "");

    if (path === null) continue;

    if (hierarchy === "0" && controllers === "") {
      memberships.push({ version: "v2", path });
    } else if (controllers?.split(",").includes("memory")) {
      memberships.push({ version: "v1", path });
    }
  }

  return memberships;
}

function parseMounts(text: string) {
  const mounts: Mount[] = [];

  for (const line of text.split("\n")) {
    const [before, after] = line.split(" - ");
    const fields = before?.split(" ");
    const details = after?.split(" ");

    if (fields === undefined || details === undefined) continue;

    const rawRoot = decodeMountPath(fields[3] ?? "");
    const visibleAncestor = rawRoot === "/..";
    const root = visibleAncestor ? "/" : normalizeCgroupPath(rawRoot);
    const point = normalizeCgroupPath(decodeMountPath(fields[4] ?? ""));
    const filesystem = details[0];
    const superOptions = details[2]?.split(",") ?? [];

    if (root === null || point === null) continue;

    if (filesystem === "cgroup2") mounts.push({ version: "v2", root, point, visibleAncestor });
    else if (filesystem === "cgroup" && superOptions.includes("memory")) {
      mounts.push({ version: "v1", root, point, visibleAncestor });
    }
  }

  return mounts;
}

function mountedPaths(membership: Membership, mount: Mount) {
  const [limitName, currentName] =
    membership.version === "v2"
      ? ["memory.max", "memory.current"]
      : ["memory.limit_in_bytes", "memory.usage_in_bytes"];

  if (mount.visibleAncestor) {
    return [
      {
        version: membership.version,
        limit: join(mount.point, limitName),
        current: join(mount.point, currentName),
      },
    ];
  }

  const relativeGroup = relativeCgroupPath(membership.path, mount.root);

  if (relativeGroup === null) return [];

  return ancestorDirs(relativeGroup).map((dir) => {
    const group = join(mount.point, dir);

    return {
      version: membership.version,
      limit: join(group, limitName),
      current: join(group, currentName),
    };
  });
}

function relativeCgroupPath(group: string, root: string) {
  if (root === "/") return group.slice(1);

  if (group === root) return "";

  if (group.startsWith(`${root}/`)) return group.slice(root.length + 1);

  return null;
}

function ancestorDirs(group: string) {
  const parts = group === "" ? [] : group.split("/");
  const dirs: string[] = [];

  for (let index = parts.length; index >= 0; index--) dirs.push(parts.slice(0, index).join("/"));

  return dirs;
}

function normalizeCgroupPath(path: string) {
  if (!path.startsWith("/")) return null;

  const parts = path.split("/").filter((part) => part.length > 0);

  if (parts.includes(".") || parts.includes("..")) return null;

  return `/${parts.join("/")}`;
}

function decodeMountPath(path: string) {
  return path.replace(/\\([0-7]{3})/g, (_escape, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

async function readNumber(filePath: string) {
  const text = (await readProc(filePath)).trim();

  if (text.length === 0) return null;

  const value = Number(text);

  return Number.isFinite(value) && value >= 0 ? value : null;
}

async function readProc(filePath: string) {
  try {
    return await Bun.file(filePath).text();
  } catch {
    return "";
  }
}
