// The left column: Inbox, Transfers, Account, then teams and their projects,
// and a small summary of what is transferring.

import { h, clear, percent, bar, setBar, plural } from "./dom.js";
import { convex, errorText } from "./bridge.js";
import { state, on } from "./state.js";
import { refreshProjects, errorWithBilling } from "./views/project.js";

function currentRoute() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if ((parts[0] === "p" || parts[0] === "pv") && parts[1])
    return { name: "drive", projectId: parts[1] };
  return { name: parts[0] || "inbox" };
}

export function mountSidebar(el) {
  const nav = h("nav.nav");
  const tree = h("div.tree");
  const dock = h("a.dock", { href: "#/transfers" });
  el.append(
    h("div.brand", h("span.brand-name", "cutroom"), h("span.brand-sub", "desktop")),
    nav,
    h("p.label", "Projects"),
    tree,
    dock,
  );

  // The team a new project is being named for: { teamId, name, busy, error }.
  let creating = null;

  async function createProject() {
    const name = creating.name.trim();
    if (!name) {
      creating.error = "Give the project a name.";
      return drawTree();
    }
    creating.busy = true;
    drawTree();
    try {
      const id = await convex("projects:create", { teamId: creating.teamId, name });
      creating = null;
      await refreshProjects();
      location.hash = `#/pv/${id}`;
    } catch (error) {
      creating.busy = false;
      creating.error = errorText(error);
      creating.editedAfterError = false;
      drawTree();
    }
  }

  function newProjectForm(team) {
    if (!creating || creating.teamId !== team._id) {
      return team.role === "viewer"
        ? null
        : h(
            "button.side-add",
            {
              onclick: () => {
                creating = {
                  teamId: team._id,
                  name: "",
                  busy: false,
                  error: "",
                  editedAfterError: false,
                };
                drawTree();
              },
            },
            "+ New project",
          );
    }
    const errEl = creating.error ? errorWithBilling(creating.error, team._id) : null;
    const billingErr = Boolean(errEl && errEl.classList.contains("billing-error"));
    const submitBtn = h(
      "button.btn.small.side-create-submit",
      {
        onclick: createProject,
        disabled: creating.busy || (billingErr && !creating.editedAfterError),
      },
      creating.busy ? "Creating..." : "Create",
    );
    const input = h("input.text.side-input", {
      "aria-label": "Project name",
      type: "text",
      placeholder: "Project name",
      maxlength: 120,
      oninput: (e) => {
        creating.name = e.target.value;
        if (!creating.editedAfterError) {
          creating.editedAfterError = true;
          submitBtn.disabled = creating.busy;
        }
      },
      onkeydown: (e) => {
        if (e.key === "Enter" && !submitBtn.disabled) createProject();
        if (e.key === "Escape") {
          creating = null;
          drawTree();
        }
      },
    });
    input.value = creating.name;
    return h(
      "div.side-create",
      h("label.side-create-label", "Project name"),
      input,
      h(
        "div.side-create-actions",
        submitBtn,
        h(
          "button.btn.small.side-create-cancel",
          {
            onclick: () => {
              creating = null;
              drawTree();
            },
          },
          "Cancel",
        ),
      ),
      errEl,
    );
  }

  async function toggle(project) {
    if (state.expanded.has(project._id)) {
      state.expanded.delete(project._id);
      return drawTree();
    }
    state.expanded.add(project._id);
    drawTree();
    if (!state.children.has(project._id)) {
      try {
        state.children.set(
          project._id,
          await convex("projects:listChildren", { projectId: project._id }),
        );
        state.childError.delete(project._id);
      } catch (error) {
        state.childError.set(project._id, errorText(error));
        state.expanded.delete(project._id);
      }
      drawTree();
    }
  }

  function projectRow(project, depth) {
    const route = currentRoute();
    const active = route.name === "drive" && route.projectId === project._id;
    const open = state.expanded.has(project._id);
    const hasKids = project.subfolderCount === undefined ? true : project.subfolderCount > 0;
    const row = h(
      "div.proj" + (active ? ".active" : ""),
      { style: `padding-left: ${12 + depth * 14}px` },
      hasKids
        ? h(
            "button.twist",
            { title: open ? "Hide folders" : "Show folders", onclick: () => toggle(project) },
            open ? "-" : "+",
          )
        : h("span.twist.none", " "),
      h("a.proj-name", { href: `#/pv/${project._id}` }, project.name),
    );
    const out = [row];
    if (open) {
      const err = state.childError.get(project._id);
      const kids = state.children.get(project._id);
      if (err) out.push(h("p.side-note", { style: `padding-left: ${26 + depth * 14}px` }, err));
      else if (!kids)
        out.push(h("p.side-note", { style: `padding-left: ${26 + depth * 14}px` }, "Loading..."));
      else for (const kid of kids) out.push(...projectRow(kid, depth + 1));
    }
    return out;
  }

  function drawTree() {
    clear(tree);
    if (state.teamsError) {
      tree.append(
        h(
          "div.side-note",
          h("p", state.teamsError),
          h("button.btn.small.inverse", { onclick: reloadTeams }, "Try again"),
        ),
      );
      return;
    }
    if (state.teams === null) {
      tree.append(h("p.side-note", "Loading your teams..."));
      return;
    }
    if (state.teams.length === 0) {
      tree.append(
        h(
          "div.side-note",
          h("p", "You aren't on a team yet."),
          h("p", "Create or join one on the cutroom website, then come back."),
        ),
      );
      return;
    }
    for (const team of state.teams) {
      tree.append(h("p.team", team.name));
      if (!team.projects || team.projects.length === 0)
        tree.append(h("p.side-note", "No projects yet."));
      else for (const project of team.projects) tree.append(...projectRow(project, 0));
      const add = newProjectForm(team);
      if (add) tree.append(add);
    }
  }

  async function reloadTeams() {
    state.teamsError = null;
    state.teams = null;
    drawTree();
    try {
      state.teams = await convex("teams:listWithProjects");
    } catch (error) {
      state.teamsError = errorText(error);
    }
    drawTree();
  }

  function drawNav() {
    clear(nav);
    const route = currentRoute();
    const unread = state.unread;
    nav.append(
      h(
        "a.nav-item" + (route.name === "inbox" ? ".active" : ""),
        { href: "#/inbox" },
        "Inbox",
        unread > 0 ? h("span.badge", String(unread)) : null,
      ),
      h(
        "a.nav-item" + (route.name === "transfers" ? ".active" : ""),
        { href: "#/transfers" },
        "Transfers",
      ),
      h(
        "a.nav-item" + (route.name === "account" ? ".active" : ""),
        { href: "#/account" },
        "Account",
        state.updateAvailable ? h("span.badge", "New") : null,
      ),
    );
  }

  const dockText = h("span.dock-text");
  const dockBar = bar(0, "thin");
  dock.append(dockText, dockBar);

  function drawDock() {
    const all = [...state.transfers.values()];
    const active = all.filter((t) => t.status === "queued" || t.status === "running");
    const failed = all.filter((t) => t.status === "failed").length;
    if (active.length === 0) {
      dockText.textContent =
        failed > 0 ? `${plural(failed, "transfer", "transfers")} failed` : "No transfers running";
      dock.classList.remove("busy");
      dockBar.style.display = "none";
      setBar(dockBar, 0);
      return;
    }
    const loaded = active.reduce((s, t) => s + t.loaded, 0);
    const total = active.reduce((s, t) => s + t.total, 0);
    dockText.textContent = `${plural(active.length, "transfer", "transfers")} running, ${percent(loaded, total)}%`;
    dock.classList.add("busy");
    dockBar.style.display = "";
    setBar(dockBar, percent(loaded, total));
  }

  function drawAll() {
    drawNav();
    drawTree();
    drawDock();
  }

  const offs = [
    on("sidebar", drawAll),
    on("route", drawAll),
    on("transfer", drawDock),
    on("inbox", drawNav),
  ];
  drawAll();

  return () => offs.forEach((off) => off());
}
