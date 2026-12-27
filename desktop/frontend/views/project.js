// What a project's Videos and Files screens share: the heading, the two tabs,
// and renaming, adding a project inside it, and deleting it.

import { h } from "../dom.js";
import { convex, errorText, openInBrowser } from "../bridge.js";
import { state, emit, findProject, teamById } from "../state.js";

const BILLING_TEXT = "An active Basic or Pro subscription is required.";

/** Reload the sidebar's teams and forget the cached children of `parentIds`. */
export async function refreshProjects(...parentIds) {
  for (const id of parentIds) if (id) state.children.delete(id);
  try {
    state.teams = await convex("teams:listWithProjects");
    state.teamsError = null;
  } catch (error) {
    state.teamsError = errorText(error);
  }
  emit("sidebar");
}

/** An error, with a way to the billing page when the plan is what's missing. */
export function errorWithBilling(text, teamId) {
  const team = teamById(teamId);
  if (!text || !text.includes(BILLING_TEXT) || !team || !state.info) return h("p.error-text", text);
  return h(
    "div.billing-error",
    h("p.error-text", "Creating projects needs an active Basic or Pro plan."),
    h(
      "button.btn.link",
      {
        onclick: () => {
          openInBrowser(`${state.info.baseUrl}/dashboard/${team.slug}/settings`).catch(() => {});
        },
      },
      "Open billing in the browser",
    ),
  );
}

/**
 * The heading and tabs of a project. `redraw` is called when the bar's own
 * state changes; `onRenamed(name)` after a rename.
 */
export function projectBar({ projectId, tab, redraw, refresh, onRenamed }) {
  const ui = { mode: null, name: "", error: "", busy: false };

  function open(mode, name = "") {
    ui.mode = ui.mode === mode ? null : mode;
    ui.name = name;
    ui.error = "";
    redraw();
  }

  async function rename(project) {
    const name = ui.name.trim();
    if (!name) {
      ui.error = "Give the project a name.";
      return redraw();
    }
    ui.busy = true;
    redraw();
    try {
      await convex("projects:update", { projectId, name });
      ui.mode = null;
      onRenamed(name);
      refreshProjects(project.parentId);
    } catch (error) {
      ui.error = errorText(error);
    }
    ui.busy = false;
    redraw();
  }

  async function createInside(project) {
    const name = ui.name.trim();
    if (!name) {
      ui.error = "Give the new project a name.";
      return redraw();
    }
    ui.busy = true;
    redraw();
    try {
      const id = await convex("projects:create", {
        teamId: project.teamId,
        parentId: projectId,
        name,
      });
      ui.mode = null;
      state.expanded.add(projectId);
      await refreshProjects(projectId);
      location.hash = `#/pv/${id}`;
    } catch (error) {
      ui.error = errorText(error);
    }
    ui.busy = false;
    redraw();
  }

  async function remove(project) {
    ui.busy = true;
    redraw();
    try {
      await convex("projects:remove", { projectId });
      ui.mode = null;
      state.expanded.delete(projectId);
      await refreshProjects(project.parentId, projectId);
      location.hash = project.parentId ? `#/pv/${project.parentId}` : "#/inbox";
    } catch (error) {
      ui.error = errorText(error);
    }
    ui.busy = false;
    redraw();
  }

  function nameForm(project, label, submit, verb) {
    const input = h("input.text", {
      "aria-label": label,
      type: "text",
      placeholder: label,
      maxlength: 120,
      oninput: (e) => {
        ui.name = e.target.value;
      },
      onkeydown: (e) => {
        if (e.key === "Enter") submit(project);
        if (e.key === "Escape") open(null);
      },
    });
    input.value = ui.name;
    return h(
      "div.create",
      h("label.field-label", label),
      input,
      h(
        "button.btn.primary",
        { onclick: () => submit(project), disabled: ui.busy },
        ui.busy ? "Saving..." : verb,
      ),
      h("button.btn.link", { onclick: () => open(null) }, "Cancel"),
      ui.error ? errorWithBilling(ui.error, project.teamId) : null,
    );
  }

  function deleteForm(project) {
    return h(
      "div.notice.error.confirm",
      h(
        "p",
        h("strong", `Delete "${project.name}"?`),
        " Its videos, notes, files and the projects inside it are deleted too. This can't be undone.",
      ),
      ui.error ? h("p.error-text", ui.error) : null,
      h(
        "div.actions",
        h(
          "button.btn.danger-solid",
          { onclick: () => remove(project), disabled: ui.busy },
          ui.busy ? "Deleting..." : "Delete project",
        ),
        h("button.btn.link", { onclick: () => open(null) }, "Keep project"),
      ),
    );
  }

  /** `project` is projects:get (with `role`), `crumbs` projects:breadcrumb. */
  function render(project, crumbs, loading) {
    const found = findProject(projectId);
    const team = project ? teamById(project.teamId) : found ? found.team : null;
    const path = (crumbs || []).slice(0, -1).map((c) => c.name);
    const name = project ? project.name : found ? found.project.name : "Project";
    const role = project ? project.role : null;
    const canWrite = role && role !== "viewer";
    const actions = [
      h(
        "button.btn.link",
        { onclick: refresh, disabled: loading },
        loading ? "Loading..." : "Refresh",
      ),
    ];
    // The button that opened a form or the delete confirmation hides while it's open.
    if (project && canWrite) {
      if (ui.mode !== "rename")
        actions.push(
          h("button.btn.link", { onclick: () => open("rename", project.name) }, "Rename"),
        );
      if (ui.mode !== "inside")
        actions.push(h("button.btn.link", { onclick: () => open("inside") }, "New sub-project"));
    }
    if (project && (role === "admin" || role === "owner") && ui.mode !== "delete") {
      actions.push(h("button.btn.link.danger", { onclick: () => open("delete") }, "Delete"));
    }
    let form = null;
    if (project && ui.mode === "rename")
      form = nameForm(project, "Project name", rename, "Save name");
    if (project && ui.mode === "inside") form = nameForm(project, "Name", createInside, "Create");
    if (project && ui.mode === "delete") form = deleteForm(project);
    return [
      h(
        "header.head",
        h(
          "div",
          h(
            "p.eyebrow",
            [team ? team.name : "Project", path.length ? "  /  " + path.join("  /  ") : ""].join(
              "",
            ),
          ),
          h("h1.display", name),
        ),
        h("div.head-actions", actions),
      ),
      form,
      h(
        "nav.tabs",
        h("a.tab" + (tab === "videos" ? ".active" : ""), { href: `#/pv/${projectId}` }, "Videos"),
        h("a.tab" + (tab === "files" ? ".active" : ""), { href: `#/p/${projectId}` }, "Files"),
      ),
    ];
  }

  return { render };
}
