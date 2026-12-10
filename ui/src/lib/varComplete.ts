// `use:varComplete` on an <input>: typing "{{" lists the variables in scope (project and
// active environment); picking one inserts "{{name}}". Values of secrets are never shown.
import { app, type EffectiveVar } from "./state.svelte";

/** Text before the caret ends inside an unfinished placeholder: "{{" plus a partial name. */
const OPEN = /\{\{\s*([A-Za-z0-9_.-]*)$/;

/** Short description of a variable for completion lists. */
export function describeVar(v: EffectiveVar): string {
  const where = app.scopeName(v.scope);
  return v.secret ? `🔒 secret · ${where}` : `${v.value || "(empty)"} · ${where}`;
}

/** Variables whose name starts with (then contains) `partial`, case-insensitively. */
export function matchVars(partial: string): EffectiveVar[] {
  const p = partial.toLowerCase();
  const all = [...app.effectiveVars.values()];
  const starts = all.filter((v) => v.name.toLowerCase().startsWith(p));
  const contains = all.filter((v) => !starts.includes(v) && v.name.toLowerCase().includes(p));
  return [...starts, ...contains];
}

export function varComplete(input: HTMLInputElement) {
  let list: HTMLDivElement | null = null;
  let items: EffectiveVar[] = [];
  let selected = 0;
  /** Start of "{{" and the caret, in the input's value. */
  let from = 0;
  let to = 0;

  function close() {
    list?.remove();
    list = null;
    items = [];
  }

  function render() {
    if (!items.length) return close();
    if (!list) {
      list = document.createElement("div");
      list.className = "var-complete";
      list.setAttribute("role", "listbox");
      // Keep focus in the input while clicking an item.
      list.addEventListener("mousedown", (e) => e.preventDefault());
      document.body.appendChild(list);
    }
    const r = input.getBoundingClientRect();
    list.style.left = `${r.left}px`;
    list.style.top = `${r.bottom + 2}px`;
    list.style.minWidth = `${Math.min(Math.max(r.width, 220), 420)}px`;
    list.replaceChildren(
      ...items.map((v, i) => {
        const row = document.createElement("div");
        row.className = "var-option" + (i === selected ? " on" : "");
        row.setAttribute("role", "option");
        const name = document.createElement("span");
        name.className = "var-name";
        name.textContent = v.name;
        const info = document.createElement("span");
        info.className = "var-info";
        info.textContent = describeVar(v);
        row.append(name, info);
        row.addEventListener("click", () => pick(v));
        return row;
      }),
    );
    list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }

  function update() {
    const caret = input.selectionStart ?? input.value.length;
    const m = OPEN.exec(input.value.slice(0, caret));
    if (!m) return close();
    from = caret - m[0].length;
    to = caret;
    items = matchVars(m[1]);
    selected = 0;
    render();
  }

  function pick(v: EffectiveVar) {
    const rest = input.value.slice(to);
    // Reuse a closing "}}" that is already there (e.g. when editing a name).
    const close_ = /^\s*\}\}/.exec(rest);
    const after = close_ ? rest.slice(close_[0].length) : rest;
    const inserted = `{{${v.name}}}`;
    input.value = input.value.slice(0, from) + inserted + after;
    const caret = from + inserted.length;
    input.setSelectionRange(caret, caret);
    close();
    // Let bind:value and oninput handlers see the change.
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function onKey(e: KeyboardEvent) {
    if (!list) {
      // Ctrl+Space inside "{{…" opens the list on demand.
      if (e.key === " " && e.ctrlKey) {
        e.preventDefault();
        update();
      }
      return;
    }
    const keys: Record<string, () => void> = {
      ArrowDown: () => (selected = (selected + 1) % items.length),
      ArrowUp: () => (selected = (selected - 1 + items.length) % items.length),
      Enter: () => pick(items[selected]),
      Tab: () => pick(items[selected]),
      Escape: () => close(),
    };
    const act = keys[e.key];
    if (!act) return;
    // Capture phase + stop: Enter/Escape must not also blur the field or close a dialog.
    e.preventDefault();
    e.stopImmediatePropagation();
    act();
    if (list) render();
  }

  const onInput = (e: Event) => {
    if (e.isTrusted) update();
  };
  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKey, true);
  input.addEventListener("blur", close);
  window.addEventListener("resize", close);

  return {
    destroy() {
      close();
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKey, true);
      input.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    },
  };
}
