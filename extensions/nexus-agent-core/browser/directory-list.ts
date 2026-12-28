import { tr, type Lang } from "../src/i18n.js";
import type { DirectoryPage } from "../src/organization-directory.js";
import type { NexusRequest } from "./data.ts";
import { PEOPLE_PAGE_SIZE } from "./people-data.ts";
import type { PeopleList } from "./people-list.ts";

export function attachDirectoryList(
  rows: HTMLElement,
  request: NexusRequest,
  lang: Lang,
  initial: string,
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
    count.textContent = "";
    rows.replaceChildren(footer);
  }

  async function load() {
    const mine = ++generation;
    footer.replaceChildren(tr(lang, "work.more.loading"));
    const page = await request<DirectoryPage>("nexus.counterpart.directory", {
      ...(keyword ? { keyword } : {}),
      offset: loaded,
      limit: PEOPLE_PAGE_SIZE,
    }).catch(() => ({ status: "unavailable" as const }));
    if (mine !== generation) {
      return;
    }
    if (page.status !== "ok") {
      if (page.status !== "unavailable") {
        clear();
      }
      footer.textContent = tr(lang, `pp.directory.${page.status}`);
      if (page.status !== "no-organization") {
        button.textContent = tr(lang, "pp.directory.retry");
        footer.append(" ", button);
      }
      return;
    }
    count.textContent = String(page.total);
    for (const person of page.items) {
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
