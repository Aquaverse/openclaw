import { tr, type Lang } from "../src/i18n.js";
import type { DirectoryPage } from "../src/organization-directory.js";
import type { NexusRequest } from "./data.ts";
import { PEOPLE_PAGE_SIZE, type PeopleDirectory } from "./people-data.ts";
import type { PeopleList } from "./people-list.ts";

export function attachDirectoryList(
  rows: HTMLElement,
  request: NexusRequest,
  lang: Lang,
  initial: string,
  directory: PeopleDirectory,
): PeopleList {
  const count = document.createElement("span");
  count.className = "nx-n";
  rows.parentElement?.querySelector(".nx-seg a.on")?.append(count);
  const footer = document.createElement("div");
  footer.className = "nx-wload";
  footer.setAttribute("role", "status");
  const button = document.createElement("button");
  button.type = "button";
  let keyword = initial;
  let generation = 0;
  let loaded = 0;
  button.addEventListener("click", () => void load());

  function clear() {
    loaded = 0;
    count.textContent = keyword ? "" : String(directory.total ?? "");
    rows.replaceChildren(footer);
    // A preview does not advance the server offset, including when retrying a failed refresh.
    if (!keyword && directory.firstPage) {
      appendRows(directory.firstPage);
    }
  }

  function readPage() {
    return request<DirectoryPage>("nexus.counterpart.directory", {
      ...(keyword ? { keyword } : {}),
      offset: loaded,
      limit: PEOPLE_PAGE_SIZE,
    }).catch(() => ({ status: "unavailable" as const }));
  }

  async function load() {
    const mine = ++generation;
    const first = !keyword && loaded === 0;
    const preview = first ? directory.firstPage : undefined;
    if (preview?.length) {
      footer.remove();
    } else {
      footer.replaceChildren(tr(lang, preview ? "pp.directory.empty" : "work.more.loading"));
    }
    const pending = first ? (directory.pending ??= readPage()) : readPage();
    const page = await pending;
    // The shared read can finish after its original pane was closed.
    const shared = directory.pending === pending;
    if (shared) {
      delete directory.pending;
      if (page.status === "ok") {
        directory.firstPage = page.items;
        directory.total = page.total;
      }
    }
    if ((shared || mine === generation) && page.status !== "ok" && page.status !== "unavailable") {
      delete directory.total;
      delete directory.firstPage;
      delete directory.pending;
    }
    if (mine !== generation) {
      return;
    }
    if (page.status !== "ok") {
      if (page.status !== "unavailable") {
        clear();
      } else if (preview?.length) {
        rows.append(footer);
      }
      footer.textContent = tr(lang, `pp.directory.${page.status}`);
      if (page.status !== "no-organization") {
        button.textContent = tr(lang, "pp.directory.retry");
        footer.append(" ", button);
      }
      return;
    }
    if (!keyword && !first) {
      directory.total = page.total;
    }
    if (preview) {
      rows.replaceChildren(footer);
    }
    count.textContent = String(page.total);
    appendRows(page.items);
    loaded += page.items.length;
    if (!loaded) {
      footer.textContent = tr(lang, keyword ? "pp.empty.search" : "pp.directory.empty");
    } else if (page.items.length && loaded < page.total) {
      button.textContent = tr(lang, "work.more.load", { n: loaded, total: page.total });
      footer.replaceChildren(button);
    } else {
      footer.remove();
    }
  }

  function appendRows(items: NonNullable<PeopleDirectory["firstPage"]>) {
    for (const person of items) {
      const row = document.createElement("div");
      row.className = "nx-directory-row nx-t-blue";
      const avatar = document.createElement("span");
      avatar.className = "nx-person-avatar";
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = Array.from(person.name || person.email)[0] ?? "";
      const profile = document.createElement("div");
      profile.className = "nx-person-copy";
      const name = document.createElement("span");
      name.className = "nx-wtt";
      name.textContent = person.name || person.email;
      if (person.isSelf) {
        const self = document.createElement("span");
        self.className = "nx-person-related-item";
        self.textContent = tr(lang, "pp.directory.self");
        name.append(" ", self);
      }
      profile.append(name);
      if (person.jobTitle) {
        const role = document.createElement("span");
        role.className = "nx-person-role";
        role.textContent = person.jobTitle;
        profile.append(role);
      }
      row.append(avatar, profile);
      if (person.name) {
        const email = document.createElement("span");
        email.className = "nx-directory-email";
        email.textContent = person.email;
        row.append(email);
      }
      footer.before(row);
    }
  }

  clear();
  void load();
  return {
    loaded: () => loaded,
    refresh(next) {
      keyword = next;
      clear();
      // The new search is visible immediately. Only its latest response may populate the rows.
      void load();
      return Promise.resolve(true);
    },
    dispose() {
      generation++;
    },
  };
}
