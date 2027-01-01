// Saves something being written shortly after typing stops, one save at a time.
// Text is never dropped: until a save is accepted it stays here, and `flush` says so.

export type SaveState =
  | { kind: "saved" | "saving" }
  | { kind: "failed"; message: string }
  | { kind: "conflict"; by: string };

export type SaveResult = { ok: true; revision: number } | { ok: false; updatedByName: string };

type Options<Draft> = {
  save: (draft: Draft, baseRevision: number) => Promise<SaveResult>;
  /** What to tell the person, and whether trying again by itself can help. */
  explain: (error: unknown) => { message: string; retry: boolean };
  onChange: (draft: Draft, state: SaveState) => void;
};

const SAVE_DELAY_MS = 800;
const RETRY_DELAY_MS = 5_000;

export class DraftSaver<Draft> {
  private draft: Draft;
  private saved: Draft;
  private state: SaveState = { kind: "saved" };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<boolean> | null = null;
  private stopped = false;

  constructor(
    draft: Draft,
    private revision: number,
    private readonly options: Options<Draft>,
  ) {
    this.draft = draft;
    this.saved = draft;
  }

  get unsaved() {
    return this.draft !== this.saved;
  }

  /** The revision the last accepted save got. */
  get savedRevision() {
    return this.revision;
  }

  private update(state: SaveState) {
    this.state = state;
    this.options.onChange(this.draft, state);
  }

  edit(change: (draft: Draft) => Draft) {
    this.draft = change(this.draft);
    // In a conflict the person chooses first; saving would only be refused again.
    if (this.state.kind === "conflict") return this.update(this.state);
    this.update({ kind: "saving" });
    this.schedule(SAVE_DELAY_MS);
  }

  private schedule(delay: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  }

  /** Saves until nothing is left. False when the text is still only here. */
  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    this.running ??= this.saveAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async saveAll(): Promise<boolean> {
    while (this.unsaved) {
      if (this.state.kind === "conflict") return false;
      const snapshot = this.draft;
      this.update({ kind: "saving" });
      try {
        const result = await this.options.save(snapshot, this.revision);
        if (!result.ok) {
          this.update({ kind: "conflict", by: result.updatedByName });
          return false;
        }
        this.revision = result.revision;
        if (this.draft === this.saved) this.draft = snapshot; // Abandoned meanwhile.
        this.saved = snapshot;
      } catch (error) {
        const { message, retry } = this.options.explain(error);
        this.update({ kind: "failed", message });
        if (retry && !this.stopped) this.schedule(RETRY_DELAY_MS);
        return false;
      }
    }
    this.update({ kind: "saved" });
    return true;
  }

  /** Someone else saved. Taken over only when nothing here would be lost. */
  offer(draft: Draft, revision: number) {
    if (revision > this.revision && !this.unsaved) this.replace(draft, revision);
  }

  /** Drops what is here for what was saved elsewhere. */
  replace(draft: Draft, revision: number) {
    this.draft = draft;
    this.saved = draft;
    this.revision = revision;
    this.update({ kind: "saved" });
  }

  /** Saves what is here over what was saved elsewhere. */
  keep(overRevision: number) {
    this.revision = overRevision;
    this.update({ kind: "saving" });
    return this.flush();
  }

  /** The person chose to lose what isn't saved. A save already sent may still land. */
  abandon() {
    clearTimeout(this.timer);
    this.stopped = true;
    this.draft = this.saved;
  }

  /** The page is going away: one last save, and no more tries after it. */
  stop() {
    this.stopped = true;
    void this.flush();
  }

  resume() {
    this.stopped = false;
  }
}
