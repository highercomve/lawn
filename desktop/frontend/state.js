// What the whole page shares, and a tiny event hub so views can react.

export const state = {
  info: null, // app_info
  auth: { state: "starting", user: null, message: null },
  teams: null, // null until loaded, then [{ _id, name, slug, role, projects: [...] }]
  teamsError: null,
  children: new Map(), // projectId -> child projects, loaded when a project is opened in the sidebar
  childError: new Map(),
  expanded: new Set(),
  unread: 0,
  updateAvailable: false, // a newer release is out (updates.js)
  inbox: { items: null, error: null, status: { ok: true, message: "" }, refreshedAt: 0 },
  transfers: new Map(), // id -> transfer view from Zig
  /** transfer id -> where it was started, so a finished upload refreshes that folder. */
  origins: new Map(),
};

const listeners = new Map();

export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name).delete(fn);
}

export function emit(name, detail) {
  for (const fn of listeners.get(name) || []) {
    try {
      fn(detail);
    } catch (error) {
      console.error(`listener for ${name} failed:`, error && error.message);
    }
  }
}

/** The projects the sidebar can show for a team's root, with a flat lookup by id. */
export function findProject(projectId) {
  for (const team of state.teams || []) {
    const hit = (team.projects || []).find((p) => p._id === projectId);
    if (hit) return { team, project: hit };
  }
  for (const [parentId, kids] of state.children) {
    const hit = kids.find((p) => p._id === projectId);
    if (hit) {
      const parent = findProject(parentId);
      return { team: parent ? parent.team : null, project: hit };
    }
  }
  return null;
}

export function teamById(teamId) {
  return (state.teams || []).find((t) => t._id === teamId) || null;
}
