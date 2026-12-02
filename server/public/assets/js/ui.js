// ModWatch UI: the small pieces of behaviour the server-rendered pages need.
(() => {
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

  // --- sidebar: desktop collapse rail + mobile sheet -------------------------
  const sidebar = $("#sidebar");
  const scrim = $("#sidebar-scrim");
  const closeButtons = $$("[data-sidebar-close]");
  const sidebarToggle = $("#sidebar-toggle");
  const desktopQuery = window.matchMedia("(min-width: 981px)");
  const sidebarKey = "modwatch.sidebar";

  function isDesktop() {
    return desktopQuery.matches;
  }

  function isCollapsed() {
    return document.documentElement.dataset.sidebar === "collapsed";
  }

  function updateSidebarToggle() {
    if (!sidebarToggle) return;
    const desktop = isDesktop();
    const expanded = desktop ? !isCollapsed() : Boolean(sidebar?.classList.contains("open"));
    const label = desktop
      ? (expanded ? "Collapse navigation" : "Expand navigation")
      : (expanded ? "Close navigation" : "Open navigation");
    sidebarToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    sidebarToggle.setAttribute("aria-label", label);
    sidebarToggle.setAttribute("title", label);
  }

  function setCollapsed(collapsed) {
    document.documentElement.dataset.sidebar = collapsed ? "collapsed" : "expanded";
    try { localStorage.setItem(sidebarKey, collapsed ? "collapsed" : "expanded"); } catch {}
    updateSidebarToggle();
    hideSidebarTooltip();
    for (const item of popovers) if (item.open) closePopover(item);
  }

  function setSidebar(open) {
    if (!sidebar) return;
    sidebar.classList.toggle("open", open);
    document.body.classList.toggle("sheet-open", open);
    if (scrim) scrim.hidden = !open;
    updateSidebarToggle();
    if (open) {
      const first = sidebar.querySelector("a, button");
      if (first) first.focus({ preventScroll: true });
    } else {
      sidebarToggle?.focus({ preventScroll: true });
    }
  }

  sidebarToggle?.addEventListener("click", () => {
    if (isDesktop()) setCollapsed(!isCollapsed());
    else setSidebar(!sidebar?.classList.contains("open"));
  });
  scrim?.addEventListener("click", () => setSidebar(false));
  for (const button of closeButtons) button.addEventListener("click", () => setSidebar(false));
  $$("#sidebar a").forEach((link) => link.addEventListener("click", () => {
    if (!isDesktop()) setSidebar(false);
  }));

  // Floating label for the icon-only rail. Fixed, so the nav's own scroll
  // container cannot clip it.
  const sidebarTooltip = $("#sidebar-tooltip");
  let tooltipTarget = null;
  let tooltipHideTimer = null;

  function hideSidebarTooltip() {
    if (!sidebarTooltip) return;
    tooltipTarget = null;
    window.clearTimeout(tooltipHideTimer);
    sidebarTooltip.classList.remove("is-visible");
    tooltipHideTimer = window.setTimeout(() => {
      if (!tooltipTarget && !sidebarTooltip.classList.contains("is-visible")) sidebarTooltip.hidden = true;
    }, 160);
  }

  function showSidebarTooltip(target) {
    if (!sidebarTooltip || !target || !isDesktop() || !isCollapsed()) return;
    const label = target.dataset.label || target.querySelector("span")?.textContent?.trim();
    if (!label) return;
    tooltipTarget = target;
    window.clearTimeout(tooltipHideTimer);
    sidebarTooltip.textContent = label;
    sidebarTooltip.hidden = false;
    const box = target.getBoundingClientRect();
    const tooltip = sidebarTooltip.getBoundingClientRect();
    let left = box.right + 10;
    left = Math.max(8, Math.min(left, window.innerWidth - tooltip.width - 8));
    let top = box.top + (box.height - tooltip.height) / 2;
    top = Math.max(8, Math.min(top, window.innerHeight - tooltip.height - 8));
    const arrow = Math.max(8, Math.min(tooltip.height - 8, box.top + box.height / 2 - top));
    sidebarTooltip.style.left = `${Math.round(left)}px`;
    sidebarTooltip.style.top = `${Math.round(top)}px`;
    sidebarTooltip.style.setProperty("--arrow-y", `${Math.round(arrow)}px`);
    if (!sidebarTooltip.classList.contains("is-visible")) {
      requestAnimationFrame(() => {
        if (tooltipTarget === target) sidebarTooltip.classList.add("is-visible");
      });
    }
  }

  for (const target of $$(".sidebar-nav .nav-item[data-label], .sidebar .user-chip[data-label]")) {
    target.addEventListener("pointerenter", () => showSidebarTooltip(target));
    target.addEventListener("pointerleave", hideSidebarTooltip);
    target.addEventListener("focus", () => showSidebarTooltip(target));
    target.addEventListener("blur", hideSidebarTooltip);
  }
  const userPop = $("#user-pop");
  userPop?.addEventListener("toggle", () => { if (userPop.open) hideSidebarTooltip(); });
  window.addEventListener("scroll", hideSidebarTooltip, true);
  window.addEventListener("resize", () => {
    hideSidebarTooltip();
    if (isDesktop() && sidebar?.classList.contains("open")) setSidebar(false);
    updateSidebarToggle();
  });
  updateSidebarToggle();

  // --- popovers built on <details> ------------------------------------------
  const popovers = $$("details.pop, details.user-pop, details.menu");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  // The Edit target form is moved to <body> while open so position: fixed is
  // measured against the viewport, not a transformed panel ancestor.
  const formPanels = new WeakMap();
  const formPanelOwners = new WeakMap();

  function closePopover(item, focus = false) {
    if (!item || !item.open || item.classList.contains("is-closing")) return;
    const summary = item.querySelector("summary");
    const done = () => {
      const formPanel = formPanels.get(item) || item.querySelector(".pop-panel-float");
      if (formPanel) {
        resetFormPanel(formPanel);
        item.appendChild(formPanel);
        formPanels.delete(item);
        formPanelOwners.delete(formPanel);
      }
      item.open = false;
      item.classList.remove("is-closing");
      summary?.setAttribute("aria-expanded", "false");
      if (focus) summary?.focus({ preventScroll: true });
    };
    if (reduceMotion.matches) return done();
    item.classList.add("is-closing");
    window.setTimeout(done, 140);
  }
  function closePopovers(except) {
    for (const item of popovers) if (item !== except) closePopover(item);
  }

  // Floating panels (the Edit target form and filter popovers) use the same
  // fixed, clamped placement as the custom select instead of an absolute box
  // that can leave the viewport on a phone.
  function positionFormPanel(item, panel) {
    if (!item?.open || !panel) return;
    const summary = item.querySelector("summary");
    if (!summary) return;
    const box = summary.getBoundingClientRect();
    const canvas = document.getElementById("main") || document.querySelector("main.canvas");
    const area = canvas
      ? canvas.getBoundingClientRect()
      : { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
    const topbar = document.querySelector(".topbar");
    const topLimit = Math.max(0, area.top, topbar ? topbar.getBoundingClientRect().bottom : 0);
    const margin = 8;
    const gap = 8;
    const leftLimit = Math.max(0, area.left);
    const rightLimit = Math.min(window.innerWidth, area.right);
    const width = Math.min(360, Math.max(220, rightLimit - leftLimit - margin * 2));
    panel.style.position = "fixed";
    panel.style.right = "auto";
    panel.style.width = `${Math.round(width)}px`;
    panel.style.maxHeight = "none";
    const height = panel.offsetHeight;
    const bottomLimit = Math.min(window.innerHeight, area.bottom || window.innerHeight);
    const below = bottomLimit - box.bottom - gap - margin;
    const above = box.top - topLimit - gap - margin;
    const up = below < Math.min(height, 260) && above > below;
    const room = Math.max(160, Math.min(window.innerHeight - margin * 2, up ? above : below));
    panel.style.maxHeight = `${Math.round(room)}px`;
    panel.style.overflowY = "auto";
    const finalHeight = Math.min(height, room);
    let top = up ? box.top - gap - finalHeight : box.bottom + gap;
    top = Math.max(topLimit + margin, Math.min(top, window.innerHeight - margin - finalHeight));
    let left = box.left;
    if (left + width > rightLimit - margin) left = rightLimit - margin - width;
    left = Math.max(leftLimit + margin, left);
    panel.style.top = `${Math.round(top)}px`;
    panel.style.left = `${Math.round(left)}px`;
  }

  function resetFormPanel(panel) {
    if (!panel) return;
    panel.style.position = "";
    panel.style.top = "";
    panel.style.left = "";
    panel.style.right = "";
    panel.style.width = "";
    panel.style.maxHeight = "";
    panel.style.overflowY = "";
  }

  const repositionFormPanels = (event) => {
    if (event?.target instanceof Element && event.target.closest(".pop-panel-float")) return;
    for (const panel of $$(".pop-panel-float")) {
      const item = formPanelOwners.get(panel) || panel.closest("details.pop");
      if (item?.open) positionFormPanel(item, panel);
    }
  };
  window.addEventListener("scroll", repositionFormPanels, true);
  window.addEventListener("resize", repositionFormPanels);
  for (const item of popovers) {
    const summary = item.querySelector("summary");
    summary?.setAttribute("aria-expanded", "false");
    summary?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (item.open) return closePopover(item, true);
      closePopovers(item);
      item.open = true;
      summary.setAttribute("aria-expanded", "true");
      item.classList.remove("is-closing");
      const panel = item.querySelector(".pop-panel, .user-pop-panel, .menu-panel");
      if (panel?.classList.contains("pop-panel-float")) {
        formPanels.set(item, panel);
        formPanelOwners.set(panel, item);
        document.body.appendChild(panel);
        positionFormPanel(item, panel);
      }
      if (panel && !reduceMotion.matches) {
        panel.classList.remove("pop-in");
        void panel.offsetWidth;
        panel.classList.add("pop-in");
        window.setTimeout(() => panel.classList.remove("pop-in"), 1100);
      }
    });
    const panel = item.querySelector(".menu-panel");
    panel?.addEventListener("click", (event) => {
      if (event.target.closest("a, button")) closePopover(item);
    });
  }
  document.addEventListener("click", (event) => {
    for (const item of popovers) {
      const formPanel = formPanels.get(item);
      if (formPanel?.contains(event.target)) continue;
      if (item.open && !item.contains(event.target)) closePopover(item);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const item of popovers) if (item.open) closePopover(item, true);
  });

  // --- mobile search panel ---------------------------------------------------
  const mobileSearch = $("#mobile-search");
  const searchToggle = $("#search-toggle");
  function setMobileSearch(open) {
    if (!mobileSearch) return;
    mobileSearch.classList.remove("is-open");
    mobileSearch.hidden = !open;
    searchToggle?.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      mobileSearch.classList.add("is-open");
      $("#mobile-search-input")?.focus({ preventScroll: true });
    }
  }
  searchToggle?.addEventListener("click", (event) => {
    event.stopPropagation();
    setMobileSearch(mobileSearch?.hidden !== false);
  });
  mobileSearch?.addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", () => {
    if (mobileSearch && !mobileSearch.hidden) setMobileSearch(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && mobileSearch && !mobileSearch.hidden) setMobileSearch(false);
  });

  // --- realtime global search -------------------------------------------------
  const searchControllers = new WeakMap();
  const searchTimers = new WeakMap();
  let searchSequence = 0;

  const KIND_BADGE_ICONS = {
    mod: '<path d="M9.5 4.5a2.5 2.5 0 0 1 5 0v1h2.5a1 1 0 0 1 1 1V9h-1a2 2 0 0 0 0 4h1v2.5a1 1 0 0 1-1 1H14v1a2.5 2.5 0 0 1-5 0v-1H6.5a1 1 0 0 1-1-1V13h1a2 2 0 0 0 0-4h-1V7.5a1 1 0 0 1 1-1h3z"/>',
    resourcepack: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4 4 3 3-2.5 4 3.5"/>',
    datapack: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
    shader: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"/>',
  };
  const kindBadgeSvg = (kind) =>
    `<svg class="kind-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${KIND_BADGE_ICONS[kind] || KIND_BADGE_ICONS.mod}</svg>`;

  function resultRow(kind, item) {
    const link = document.createElement("a");
    link.className = "search-result";
    link.href = kind === "mod" ? `/mods/${item.id}` : `/instances/${item.id}`;
    const icon = document.createElement("span");
    icon.className = "search-result-icon";
    if (item.icon) {
      const image = document.createElement("img");
      image.src = item.icon;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => { icon.textContent = (item.initials || "?").slice(0, 2); });
      icon.appendChild(image);
    } else {
      icon.textContent = (item.initials || "?").slice(0, 2);
    }
    const copy = document.createElement("span");
    copy.className = "search-result-copy";
    const title = document.createElement("span");
    title.className = "search-result-title";
    title.textContent = item.name;
    const meta = document.createElement("span");
    meta.className = "search-result-meta";
    if (kind === "mod" && item.kindLabel) {
      const badge = document.createElement("span");
      badge.className = `kind-badge kind-${item.kind || "mod"}`;
      badge.innerHTML = kindBadgeSvg(item.kind || "mod");
      const badgeLabel = document.createElement("span");
      badgeLabel.textContent = item.kindLabel;
      badge.appendChild(badgeLabel);
      meta.append(badge, document.createTextNode(` ${item.instance || "Instance"} · ${item.version || "No version"}`));
    } else {
      meta.textContent = kind === "mod"
        ? `${item.instance || "Instance"} · ${item.version || "No version"}`
        : item.scope || "Instance";
    }
    copy.append(title, meta);
    const state = document.createElement("span");
    state.className = "search-result-state";
    state.textContent = item.state || (kind === "mod" ? "Mod" : "Instance");
    link.append(icon, copy, state);
    return link;
  }

  function loadingResults(results) {
    results.innerHTML = '<div class="search-loading" aria-hidden="true"><span></span><span></span><span></span></div>';
  }

  function renderResults(results, data, query) {
    results.replaceChildren();
    const groups = [];
    if (data.mods?.length) {
      const group = document.createElement("div");
      group.className = "search-result-group";
      const head = document.createElement("p");
      head.className = "search-result-head";
      head.innerHTML = `<span>Projects</span><span class="search-result-count">${data.mods.length}${data.totalMods > data.mods.length ? " of " + data.totalMods : ""}</span>`;
      group.appendChild(head);
      for (const item of data.mods) group.appendChild(resultRow("mod", item));
      groups.push(group);
    }
    if (data.instances?.length) {
      const group = document.createElement("div");
      group.className = "search-result-group";
      const head = document.createElement("p");
      head.className = "search-result-head";
      head.innerHTML = `<span>Instances</span><span class="search-result-count">${data.instances.length}${data.totalInstances > data.instances.length ? " of " + data.totalInstances : ""}</span>`;
      group.appendChild(head);
      for (const item of data.instances) group.appendChild(resultRow("instance", item));
      groups.push(group);
    }
    if (!groups.length) {
      const empty = document.createElement("p");
      empty.className = "search-result-empty";
      empty.textContent = `No match for “${query}”`;
      groups.push(empty);
    }
    for (const group of groups) results.appendChild(group);
    results.hidden = false;
    results.classList.add("is-open");
  }

  for (const input of $$("[data-global-search]")) {
    const form = input.closest("form");
    const results = form?.querySelector("[data-search-results]");
    if (!results) continue;

    const close = () => {
      results.hidden = true;
      results.classList.remove("is-open");
    };
    const run = async () => {
      const q = input.value.trim();
      if (q.length < 2) return close();
      searchControllers.get(input)?.abort();
      const controller = new AbortController();
      searchControllers.set(input, controller);
      const sequence = ++searchSequence;
      loadingResults(results);
      results.hidden = false;
      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
          headers: { accept: "application/json" },
        });
        if (!response.ok) throw new Error("search");
        const data = await response.json();
        if (sequence !== searchSequence) return;
        renderResults(results, data, q);
      } catch (err) {
        if (err.name === "AbortError") return;
        results.replaceChildren();
        const empty = document.createElement("p");
        empty.className = "search-result-empty";
        empty.textContent = "Search is unavailable right now.";
        results.appendChild(empty);
      }
    };

    input.addEventListener("input", () => {
      window.clearTimeout(searchTimers.get(input));
      searchTimers.set(input, window.setTimeout(run, 220));
    });
    input.addEventListener("focus", () => {
      if (input.value.trim().length >= 2 && results.hidden) run();
    });
    input.addEventListener("keydown", (event) => {
      const options = $$(".search-result", results);
      if (!options.length) return;
      let active = options.indexOf($(".search-result.is-active", results));
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        active = (active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
        for (const option of options) option.classList.remove("is-active");
        options[active].classList.add("is-active");
        options[active].scrollIntoView({ block: "nearest" });
      } else if (event.key === "Enter" && active >= 0) {
        event.preventDefault();
        options[active].click();
      } else if (event.key === "Escape") {
        close();
      }
    });
    form.addEventListener("submit", (event) => {
      const active = $(".search-result.is-active", results);
      if (active) {
        event.preventDefault();
        active.click();
      }
    });
    document.addEventListener("click", (event) => {
      if (!form.contains(event.target)) close();
    });
  }

  // --- realtime project search on the add-mod page ---------------------------
  for (const form of $$("form[data-realtime-search]")) {
    const target = $(form.dataset.realtimeSearch || "");
    if (!target) continue;
    const field = $('input[type="search"]', form);
    const status = $("[data-search-live]", form.parentElement);
    const statusText = $("[data-search-live-text]", form.parentElement);
    const empty = document.createElement("div");
    empty.className = "panel-body";
    empty.innerHTML = '<p class="faint" style="font-size:12px;text-align:center">Search is unavailable right now. Use the Search button to retry.</p>';
    let timer = null;
    let controller = null;
    let sequence = 0;

    const skeleton = () => {
      target.innerHTML = '<div class="result-skeleton" aria-hidden="true"><span></span><span></span><span></span><span></span></div>';
    };
    const setStatus = (text) => {
      if (!status) return;
      status.hidden = !text;
      if (text && statusText) statusText.textContent = text;
    };
    const run = async () => {
      controller?.abort();
      controller = new AbortController();
      const mine = ++sequence;
      const url = new URL(form.action, location.href);
      for (const [key, value] of new FormData(form)) if (value !== "") url.searchParams.set(key, value);
      setStatus("Searching Modrinth and GitHub…");
      skeleton();
      try {
        const response = await fetch(url.pathname + url.search, {
          signal: controller.signal,
          cache: "no-store",
          headers: { "X-Requested-With": "fetch" },
        });
        if (!response.ok) throw new Error("search failed");
        const html = await response.text();
        if (mine !== sequence) return;
        target.innerHTML = html;
        target.querySelector(".table-wrap")?.classList.add("table-live");
        history.replaceState(null, "", url.pathname + url.search);
      } catch (err) {
        if (err.name === "AbortError" || mine !== sequence) return;
        target.replaceChildren(empty);
      } finally {
        if (mine === sequence) setStatus("");
        topFinish();
      }
    };
    field?.addEventListener("input", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(run, 300);
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      window.clearTimeout(timer);
      run();
    });
  }

  // --- realtime server-rendered table search --------------------------------
  for (const form of $$("form[data-live-search]")) {
    const targetSelector = form.dataset.liveSearch;
    const target = targetSelector ? $(targetSelector) : null;
    if (!target) continue;
    const field = $('input[type="search"]', form);
    let timer = null;
    let controller = null;
    const status = document.createElement("span");
    status.className = "filter-status";
    status.hidden = true;
    status.innerHTML = "Searching…";
    form.querySelector(".toolbar-right")?.prepend(status);

    const fetchResults = async (url) => {
      controller?.abort();
      controller = new AbortController();
      form.closest(".panel")?.classList.add("is-loading");
      status.hidden = false;
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          cache: "no-store",
          headers: { "X-Requested-With": "fetch" },
        });
        if (!response.ok) throw new Error("fetch");
        const text = await response.text();
        const doc = new DOMParser().parseFromString(text, "text/html");
        const next = doc.querySelector(targetSelector);
        if (!next) return;
        target.innerHTML = next.innerHTML;
        target.querySelector(".table-wrap")?.classList.add("table-live");
        document.dispatchEvent(new CustomEvent("mw:results-replaced"));
        const nextCount = doc.querySelector(".count-note");
        const currentCount = form.querySelector(".count-note");
        if (nextCount && currentCount) currentCount.textContent = nextCount.textContent;
        history.replaceState(null, "", url);
      } catch (err) {
        if (err.name !== "AbortError") form.submit();
      } finally {
        form.closest(".panel")?.classList.remove("is-loading");
        status.hidden = true;
        topFinish();
      }
    };
    // Repeated params (kind, source) must stay repeated: appending keeps every
    // checked box, while set() would leave only the last one.
    const formUrl = () => {
      const url = new URL(form.action, location.href);
      url.search = "";
      for (const [key, value] of new FormData(form)) {
        if (value !== "") url.searchParams.append(key, value);
      }
      return url;
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const url = formUrl();
        fetchResults(url.pathname + url.search);
      }, 360);
    };
    field?.addEventListener("input", schedule);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const url = formUrl();
      fetchResults(url.pathname + url.search);
    });
    target.addEventListener("click", (event) => {
      const link = event.target.closest(".pager a");
      if (!link) return;
      event.preventDefault();
      fetchResults(link.href);
    });
  }

  // --- dialogs ---------------------------------------------------------------
  function openDialog(dialog) {
    if (!dialog) return;
    dialog.classList.remove("is-closing");
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    document.body.classList.add("dialog-open");
    const focusable = dialog.querySelector("input, select, textarea, button");
    if (focusable) focusable.focus({ preventScroll: true });
  }
  function closeDialog(dialog) {
    if (!dialog || !dialog.open || dialog.classList.contains("is-closing")) return;
    const done = () => {
      dialog.classList.remove("is-closing");
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
      document.body.classList.remove("dialog-open");
    };
    if (reduceMotion.matches) return done();
    dialog.classList.add("is-closing");
    window.setTimeout(done, 140);
  }

  for (const trigger of $$("[data-dialog-open]")) {
    trigger.addEventListener("click", () => openDialog(document.getElementById(trigger.dataset.dialogOpen)));
  }
  for (const dialog of $$("dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog || dialog.classList.contains("is-closing")) return;
      // A backdrop click is almost always accidental. Keep the dialog open and
      // answer with a short zoom pulse. The Web Animations API keeps this
      // separate from the dialog's open animation, so it cannot restart the
      // pop-in and make the dialog flash when the pulse ends.
      if (reduceMotion.matches || typeof dialog.animate !== "function") return;
      dialog.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1.035)" },
          { transform: "scale(0.985)" },
          { transform: "scale(1)" },
        ],
        { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
      );
    });
    for (const closer of $$("[data-dialog-close]", dialog)) {
      closer.addEventListener("click", () => closeDialog(dialog));
    }
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (sidebar?.classList.contains("open")) setSidebar(false);
    const open = $("dialog[open]");
    if (open && !open.hasAttribute("data-static")) closeDialog(open);
  });

  // --- the "unknown mod detected" dialog ------------------------------------
  const unknownDialog = $("#unknown-dialog");
  for (const trigger of $$("[data-unknown-open]")) {
    trigger.addEventListener("click", () => {
      if (!unknownDialog) return;
      const file = trigger.dataset.unknownFile || "Unknown file";
      const form = $("#unknown-form", unknownDialog);
      if (form) form.setAttribute("action", trigger.dataset.unknownAction || "");
      const set = (selector, value) => {
        const node = $(selector, unknownDialog);
        if (node) node.textContent = value;
      };
      set("#unknown-file", file);
      set("#unknown-jar", trigger.dataset.unknownJar || "No mod metadata inside the jar");
      set("#unknown-version", trigger.dataset.unknownVersion || "Unknown version");
      set("#unknown-reason", trigger.dataset.unknownReason || "No match on Modrinth or CurseForge");
      set("#unknown-folder", trigger.dataset.unknownFolder || "mods/");
      const source = $("#unknown-source", unknownDialog);
      if (source) source.value = trigger.dataset.unknownUrl || "";
      const choice = $('input[name="action"][value="source"]', unknownDialog);
      if (choice) {
        choice.checked = true;
        choice.dispatchEvent(new Event("change", { bubbles: true }));
      }
      openDialog(unknownDialog);
    });
  }
  if (unknownDialog) {
    for (const radio of $$('input[name="action"]', unknownDialog)) {
      radio.addEventListener("change", () => {
        for (const section of $$("[data-unknown-section]", unknownDialog)) {
          section.hidden = section.dataset.unknownSection !== radio.value;
        }
      });
    }
  }

  // --- file drop zone --------------------------------------------------------
  const zone = $("[data-dropzone]");
  if (zone) {
    const input = $('input[type="file"]', zone);
    const name = $("[data-dropzone-name]", zone);
    const show = () => {
      if (!name) return;
      const file = input?.files?.[0];
      name.textContent = file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MB` : "No file chosen yet";
      zone.classList.toggle("has-file", Boolean(file));
    };
    input?.addEventListener("change", show);
    for (const type of ["dragenter", "dragover"]) {
      zone.addEventListener(type, (event) => {
        event.preventDefault();
        zone.classList.add("is-over");
      });
    }
    for (const type of ["dragleave", "drop"]) {
      zone.addEventListener(type, (event) => {
        event.preventDefault();
        zone.classList.remove("is-over");
      });
    }
    zone.addEventListener("drop", (event) => {
      if (!input || !event.dataTransfer?.files?.length) return;
      input.files = event.dataTransfer.files;
      show();
    });
    zone.addEventListener("click", (event) => {
      if (event.target.closest("button")) return;
      input?.click();
    });
  }

  // --- faceted filters: text + kind + source + action -----------------------
  for (const scope of $$("[data-facet-filter]")) {
    const target = $(scope.dataset.facetTarget || "");
    if (!target) continue;
    const rows = $$("[data-row]", target);
    const search = $("[data-facet-search]", scope);
    const kinds = $$("[data-facet-kind]", scope);
    const sources = $$("[data-facet-source]", scope);
    const actions = $$("[data-facet-action]", scope);
    const allFilters = [...kinds, ...sources, ...actions];
    const count = $("[data-facet-count]", scope);
    const badge = $("[data-facet-count-badge]", scope);
    const chips = $("[data-facet-chips]", scope);
    const empty = $(scope.dataset.facetEmpty || "");
    const noun = scope.dataset.facetNoun || "project";
    const total = rows.length;

    const labelFor = (input) => input.closest("label")?.querySelector("span")?.textContent?.trim() || input.value;
    const checked = (list) => list.filter((input) => input.checked).map((input) => input.value);

    const makeChip = (label, onRemove) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.append(document.createTextNode(`${label} `));
      const mark = document.createElement("span");
      mark.className = "chip-x";
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = "×";
      chip.append(mark);
      chip.addEventListener("click", onRemove);
      return chip;
    };

    const apply = () => {
      const needle = (search?.value || "").trim().toLowerCase();
      const pickedKinds = checked(kinds);
      const pickedSources = checked(sources);
      const pickedActions = checked(actions);
      let shown = 0;
      for (const row of rows) {
        const hit = (!needle || row.textContent.toLowerCase().includes(needle))
          && (!pickedKinds.length || pickedKinds.includes(row.dataset.kind))
          && (!pickedSources.length || pickedSources.includes(row.dataset.source))
          && (!pickedActions.length || pickedActions.includes(row.dataset.action));
        row.hidden = !hit;
        if (hit) shown += 1;
        else {
          const box = row.querySelector(".mod-select");
          if (box) box.checked = false;
        }
      }
      if (count) {
        count.textContent = shown === total
          ? `${shown} ${noun}${shown === 1 ? "" : "s"}`
          : `${shown} of ${total} ${noun}${total === 1 ? "" : "s"}`;
      }
      const activeCount = pickedKinds.length + pickedSources.length + pickedActions.length;
      if (badge) {
        badge.textContent = String(activeCount);
        badge.hidden = activeCount === 0;
      }
      if (empty) empty.hidden = shown > 0;
      if (chips) {
        chips.replaceChildren();
        const active = [
          ...kinds.filter((input) => input.checked).map((input) => ({ input, label: labelFor(input) })),
          ...sources.filter((input) => input.checked).map((input) => ({ input, label: labelFor(input) })),
          ...actions.filter((input) => input.checked).map((input) => ({ input, label: labelFor(input) })),
        ];
        chips.hidden = active.length === 0;
        if (active.length) {
          const caption = document.createElement("span");
          caption.className = "filter-chips-label";
          caption.textContent = "Active";
          chips.append(caption);
          for (const item of active) {
            chips.append(makeChip(item.label, () => {
              item.input.checked = false;
              apply();
            }));
          }
          const clear = document.createElement("button");
          clear.type = "button";
          clear.className = "chip chip-clear";
          clear.textContent = "Clear all";
          clear.addEventListener("click", () => {
            for (const input of allFilters) input.checked = false;
            if (search) search.value = "";
            apply();
          });
          chips.append(clear);
        }
      }
      scope.dispatchEvent(new CustomEvent("mw:filterchange", { bubbles: true }));
    };

    search?.addEventListener("input", apply);
    for (const input of allFilters) input.addEventListener("change", apply);
    $("[data-facet-clear]", scope)?.addEventListener("click", () => {
      for (const input of allFilters) input.checked = false;
      if (search) search.value = "";
      apply();
    });
    apply();
  }

  // --- public share: select visible projects for a zipped download ----------
  const shareZipForm = $("#share-zip-form");
  if (shareZipForm) {
    const boxes = $$('.mod-select[form="share-zip-form"]');
    const selectAll = $("[data-share-select-all]");
    const submit = $("[data-share-zip-submit]");
    const label = $("[data-share-zip-label]");
    const visibleBoxes = () => boxes.filter((box) => !box.closest("tr")?.hidden);
    const sync = () => {
      const selected = boxes.filter((box) => box.checked).length;
      if (submit) submit.disabled = selected === 0;
      if (label) label.textContent = selected ? `Download selected (${selected})` : "Download selected";
      if (selectAll) {
        const visible = visibleBoxes();
        const picked = visible.filter((box) => box.checked).length;
        selectAll.checked = visible.length > 0 && picked === visible.length;
        selectAll.indeterminate = picked > 0 && picked < visible.length;
      }
    };
    selectAll?.addEventListener("change", () => {
      for (const box of visibleBoxes()) box.checked = selectAll.checked;
      sync();
    });
    for (const box of boxes) box.addEventListener("change", sync);
    document.addEventListener("mw:filterchange", sync);
    sync();
  }

  // --- filters that only touch the DOM --------------------------------------
  for (const input of $$("[data-filter]")) {
    const target = $(input.dataset.filterTarget || "");
    if (!target) continue;
    const rows = $$("[data-row]", target);
    const empty = $(input.dataset.filterEmpty || "");
    input.addEventListener("input", () => {
      const needle = input.value.trim().toLowerCase();
      let shown = 0;
      for (const row of rows) {
        const hit = !needle || row.textContent.toLowerCase().includes(needle);
        row.hidden = !hit;
        if (hit) shown += 1;
      }
      if (empty) empty.hidden = shown > 0;
    });
  }

  // --- selects that submit their GET form -----------------------------------
  for (const select of $$("[data-autosubmit]")) {
    select.addEventListener("change", () => select.form?.requestSubmit());
  }

  // --- confirmation dialog (RuangAset-style native dialog) -------------------
  function confirmAction(options = {}) {
    const modal = $("#confirm-modal");
    const title = $("#confirm-title");
    const kicker = $("#confirm-kicker");
    const message = $("#confirm-message");
    const note = $("#confirm-note");
    const list = $("#confirm-list");
    const error = $("#confirm-error");
    const ok = $("#confirm-ok");
    const cancel = $("#confirm-cancel");
    const close = $("#confirm-close");
    if (!modal || !title || !message || !ok) {
      return Promise.resolve(window.confirm(options.message || "Continue?"));
    }
    return new Promise((resolve) => {
      let settled = false;
      const restoreFocus = document.activeElement;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const reset = () => {
        modal.classList.remove("is-closing");
        if (error) { error.hidden = true; error.textContent = ""; }
        if (list) { list.hidden = true; list.innerHTML = ""; }
        if (note) { note.hidden = true; note.textContent = ""; }
        ok.disabled = false;
        ok.textContent = options.confirmLabel || (options.danger ? "Delete" : "Continue");
        ok.className = `btn ${options.danger ? "danger" : "primary"}`;
        if (cancel) cancel.textContent = options.cancelLabel || "Cancel";
        if (kicker) kicker.textContent = options.kicker || "Confirm";
      };
      const done = (value) => {
        if (settled) return;
        settled = true;
        modal.classList.add("is-closing");
        const finish = () => {
          modal.classList.remove("is-closing");
          if (typeof modal.close === "function") modal.close();
          else modal.removeAttribute("open");
          document.body.classList.remove("dialog-open");
          restoreFocus?.focus?.({ preventScroll: true });
          resolve(value);
        };
        if (reduce) finish();
        else window.setTimeout(finish, 150);
      };
      for (const details of $$("details.menu[open], details.pop[open], details.user-pop[open]")) details.open = false;
      reset();
      title.textContent = options.title || "Confirm action";
      message.textContent = options.message || "Continue with this action?";
      if (note && options.note) { note.hidden = false; note.textContent = options.note; }
      if (list && Array.isArray(options.details) && options.details.length) {
        list.hidden = false;
        for (const item of options.details) {
          const li = document.createElement("li");
          li.textContent = item;
          list.appendChild(li);
        }
      }
      if (typeof modal.showModal === "function") {
        if (modal.open) modal.close();
        modal.showModal();
      } else modal.setAttribute("open", "");
      document.body.classList.add("dialog-open");
      window.setTimeout(() => (cancel || ok).focus({ preventScroll: true }), 30);

      ok.onclick = () => done(true);
      if (cancel) cancel.onclick = () => done(false);
      if (close) close.onclick = () => done(false);
      modal.oncancel = (event) => { event.preventDefault(); done(false); };
    });
  }
  window.MWConfirm = confirmAction;
  window.RA = window.RA || {};
  window.RA.confirm = confirmAction;

  // --- apply-only checkbox updates its confirmation text --------------------
  for (const form of $$("form[data-sync-apply]")) {
    const box = form.querySelector('input[name="no_restart"]');
    if (!box) continue;
    const sync = () => {
      form.dataset.confirm = box.checked ? form.dataset.confirmOnly : form.dataset.confirmRestart;
      form.dataset.confirmLabel = box.checked ? "Apply only" : "Apply and restart";
    };
    box.addEventListener("change", sync);
    sync();
  }

  // --- destructive forms ask once -------------------------------------------
  for (const form of $$("form[data-confirm]")) {
    form.addEventListener("submit", async (event) => {
      if (form.dataset.confirmed === "1") return;
      event.preventDefault();
      const danger = Boolean(form.querySelector(".danger"));
      const needsUpdate = form.action.includes("/update");
      const ok = await confirmAction({
        title: form.dataset.confirmTitle || (danger ? "Confirm removal" : needsUpdate ? "Download and update?" : "Confirm action"),
        message: form.dataset.confirm,
        confirmLabel: form.dataset.confirmLabel || (danger ? "Delete" : needsUpdate ? "Update" : "Continue"),
        kicker: form.dataset.confirmKicker || "Confirm",
        danger,
      });
      if (!ok) {
        topFinish();
        return;
      }
      form.dataset.confirmed = "1";
      window.setTimeout(() => { delete form.dataset.confirmed; }, 8000);
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.submit();
    });
  }

  // --- long-running forms show a pending state -------------------------------
  for (const form of $$("form[data-busy-label]")) {
    form.addEventListener("submit", (event) => {
      if (event.defaultPrevented) return;
      const button = form.querySelector('button[type="submit"]');
      if (!button) return;
      button.disabled = true;
      button.textContent = form.dataset.busyLabel || "Working…";
    });
  }

  // A progress operation id is only needed while the request runs. Strip it
  // from the address bar so copied links stay clean.
  try {
    const current = new URL(location.href);
    if (current.searchParams.has("progress_op")) {
      current.searchParams.delete("progress_op");
      history.replaceState(null, "", `${current.pathname}${current.search}${current.hash}`);
    }
  } catch {}

  // --- global top loading bar ----------------------------------------------
  const topBar = $("#mw-progress-bar");
  let topTimer = null;
  let topVisible = false;
  let topCount = 0;
  const topStart = () => {
    topCount += 1;
    if (topVisible) return;
    window.clearTimeout(topTimer);
    topTimer = window.setTimeout(() => {
      if (topCount <= 0 || !topBar) return;
      topVisible = true;
      topBar.classList.remove("is-done");
      topBar.classList.add("is-active");
    }, 120);
  };
  const topFinish = () => {
    topCount = Math.max(0, topCount - 1);
    if (topCount > 0) return;
    window.clearTimeout(topTimer);
    if (!topVisible || !topBar) return;
    topBar.classList.add("is-done");
    window.setTimeout(() => {
      topBar.classList.remove("is-active", "is-done");
      topVisible = false;
    }, 320);
  };
  window.addEventListener("pageshow", () => { topCount = 0; topFinish(); });
  document.addEventListener("submit", (event) => {
    // A form whose response is a file never navigates away, so the top bar
    // would never get its finish event. Those forms opt out with data-download.
    if (event.target instanceof HTMLFormElement && event.target.hasAttribute("data-download")) return;
    topStart();
  }, true);
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a[href]");
    if (!link) return;
    const href = link.getAttribute("href");
    if (!href || href.startsWith("#") || link.target === "_blank" || link.hasAttribute("download") || link.hasAttribute("data-download")) return;
    try {
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin) return;
    } catch { return; }
    topStart();
  }, true);
  // --- progress dialog for long writes, uploads and navigations --------------
  const progressModal = $("#progress-modal");
  let progressBusy = false;
  let progressGuard = null;
  const ensureProgressOpen = () => {
    if (!progressModal || !progressBusy || progressModal.open) return;
    try { progressModal.showModal(); } catch {}
  };
  const setProgressBusy = (value) => {
    progressBusy = Boolean(value);
    progressModal?.classList.toggle("is-busy", progressBusy);
    if (progressModal) progressModal.setAttribute("aria-busy", progressBusy ? "true" : "false");
    if (progressBusy) {
      ensureProgressOpen();
      if (!progressGuard) progressGuard = window.setInterval(ensureProgressOpen, 250);
    } else if (progressGuard) {
      window.clearInterval(progressGuard);
      progressGuard = null;
    }
  };
  if (progressModal) {
    // The loading dialog is a hard stop: Escape, a backdrop click or a stray
    // close() must not remove it while the request is still running.
    progressModal.setAttribute("closedby", "none");
    progressModal.addEventListener("cancel", (event) => {
      if (progressBusy) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    progressModal.addEventListener("close", ensureProgressOpen);
    progressModal.addEventListener("click", (event) => {
      if (event.target === progressModal) {
        event.preventDefault();
        window.setTimeout(ensureProgressOpen, 0);
      }
    });
    progressModal.addEventListener("keydown", (event) => {
      if (progressBusy && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
    });
  }

  const makeOp = () => {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };

  const refreshCsrfToken = async (form) => {
    try {
      const response = await fetch(new URL("../api/csrf", location.href), { cache: "no-store", headers: { "X-Requested-With": "fetch" } });
      if (!response.ok) return "";
      const data = await response.json();
      const token = data?.token;
      if (!token) return "";
      const input = form.querySelector('input[name="_csrf"]');
      if (input) input.value = token;
      return token;
    } catch {
      return "";
    }
  };

  const progressOpFor = (form) => {
    let input = form.querySelector('input[name="progress_op"]');
    if (!input) {
      input = document.createElement("input");
      input.type = "hidden";
      input.name = "progress_op";
      form.appendChild(input);
    }
    if (!input.value) input.value = makeOp();
    return input.value;
  };

  const bindProgress = (form, mode) => {
    form.addEventListener("submit", async (event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      // A submit button can point somewhere else with formaction (the cancel
      // button on the import preview does). Always honour that override.
      const submitter = event.submitter || null;
      const progressSource = submitter || form;
      // A plain button's formAction property points at the current page, so
      // only use it when the button actually overrides the form action.
      let action = submitter?.hasAttribute("formaction") ? submitter.formAction : form.action;
      if (!progressModal) {
        if (mode === "upload" || mode === "nav" || mode === "background") {
          // A native submit keeps the old page visible while the server works.
          form.submit();
        } else {
          HTMLFormElement.prototype.submit.call(form);
        }
        return;
      }

      const body = $(".progress-body", progressModal);
      const spinner = $(".progress-spinner", progressModal);
      const check = $("#progress-check", progressModal);
      const title = $("#progress-title", progressModal);
      const message = $("#progress-message", progressModal);
      const list = $("#progress-steps", progressModal);
      const kicker = $("#progress-kicker", progressModal);
      const errorBox = $("#progress-error", progressModal);
      const foot = $("#progress-foot", progressModal);
      const cont = $("#progress-continue", progressModal);
      const meter = $("#progress-meter", progressModal);
      const meterFill = $("#progress-meter-fill", progressModal);
      const restartForm = $("#progress-restart", progressModal);
      let interval = null;
      let source = null;
      let busy = true;
      let sseSeen = false;
      let navigated = false;
      let finished = false;
      let backgroundJobId = "";
      let pollTimer = null;
      let lastPercent = 0;
      const logLines = new Map();
      setProgressBusy(true);

      const stopTimer = () => { if (interval) { window.clearInterval(interval); interval = null; } };
      const closeSource = () => { if (source) { source.close(); source = null; } };
      const stopPoll = () => { if (pollTimer) { window.clearInterval(pollTimer); pollTimer = null; } };
      const setMeter = (percent) => {
        if (!meter || !meterFill) return;
        const value = Math.max(lastPercent, Math.min(100, Number(percent) || 0));
        lastPercent = value;
        meter.hidden = false;
        meterFill.style.width = `${value}%`;
      };
      const logLine = (text, key = "", attempt = 0) => {
        if (!list || !text) return;
        const id = key || text;
        const seen = logLines.get(id);
        if (seen && seen.li.isConnected) {
          seen.count = Math.max(seen.count + 1, Number(attempt) || 0);
          seen.li.textContent = `${text} (${seen.count})`;
          list.appendChild(seen.li);
          list.scrollTop = list.scrollHeight;
          return;
        }
        const item = document.createElement("li");
        item.textContent = attempt ? `${text} (${attempt})` : text;
        item.classList.add("is-done", "is-log");
        list.appendChild(item);
        logLines.set(id, { li: item, count: Number(attempt) || 1 });
        while (list.children.length > 40) list.firstElementChild.remove();
        list.scrollTop = list.scrollHeight;
      };
      const finish = (result, text, nextUrl, label, options = {}) => {
        // A successful result keeps the dialog locked until the user presses
        // the action button. Only an error frees Escape and the backdrop.
        finished = true;
        busy = result === "ok";
        setProgressBusy(result === "ok");
        stopTimer();
        closeSource();
        stopPoll();
        if (restartForm) {
          restartForm.hidden = !options.restartUrl;
          if (options.restartUrl) restartForm.action = options.restartUrl;
        }
        if (list) {
          for (const item of list.children) {
            item.classList.remove("is-active");
            item.classList.add("is-done");
          }
        }
        if (result === "ok") {
          body?.classList.add("is-done");
          if (spinner) spinner.style.display = "none";
          if (check) check.hidden = false;
          if (title) title.textContent = progressSource.dataset.progressDoneTitle || form.dataset.progressDoneTitle || "Complete";
          if (message) message.textContent = text || "The request was processed.";
          if (kicker) kicker.textContent = "Complete";
          setMeter(100);
        } else if (result === "rolledback") {
          body?.classList.add("is-error");
          if (spinner) spinner.style.display = "none";
          if (title) title.textContent = "Rolled back";
          if (message) {
            message.textContent = options.ready === false
              ? "The previous files were restored, but the server did not report ready again."
              : "The server is running again with the previous files.";
          }
          if (kicker) kicker.textContent = "Rolled back";
          if (errorBox) { errorBox.hidden = false; errorBox.textContent = text || "The apply was undone."; }
        } else {
          body?.classList.add("is-error");
          if (spinner) spinner.style.display = "none";
          if (title) title.textContent = "Could not finish";
          if (message) message.textContent = "The request did not complete.";
          if (kicker) kicker.textContent = "Failed";
          if (errorBox) { errorBox.hidden = false; errorBox.textContent = text; }
        }
        if (foot) foot.hidden = false;
        if (cont) {
          cont.hidden = false;
          cont.href = nextUrl || location.href;
          cont.textContent = label || (result === "ok" ? "Continue" : "Reload page");
        }
      };

      body?.classList.remove("is-done", "is-error");
      finished = false;
      stopPoll();
      logLines.clear();
      if (restartForm) restartForm.hidden = true;
      if (check) check.hidden = true;
      if (spinner) spinner.style.display = "";
      if (foot) foot.hidden = true;
      if (cont) cont.hidden = true;
      if (errorBox) { errorBox.hidden = true; errorBox.textContent = ""; }
      if (meter) { meter.hidden = true; meterFill && (meterFill.style.width = "0%"); }
      if (title) title.textContent = progressSource.dataset.progressTitle || form.dataset.progressTitle || "Working…";
      if (message) message.textContent = progressSource.dataset.progressMessage || form.dataset.progressMessage || "Keep this tab open while ModWatch finishes.";
      if (kicker) kicker.textContent = progressSource.dataset.progressKicker || form.dataset.progressKicker || "Working";
      progressModal.setAttribute("aria-busy", "true");

      stopTimer();
      if (list) {
        list.replaceChildren();
        const steps = String(progressSource.dataset.progressSteps || form.dataset.progressSteps || "").split("|").filter(Boolean);
        steps.forEach((step, index) => {
          const item = document.createElement("li");
          item.textContent = step;
          if (index === 0) item.classList.add("is-active");
          list.appendChild(item);
        });
        if (steps.length > 1) {
          let active = 0;
          interval = window.setInterval(() => {
            if (sseSeen) return;
            const items = [...list.children];
            if (!items.length) return;
            items[active]?.classList.remove("is-active");
            items[active]?.classList.add("is-done");
            active = Math.min(active + 1, items.length - 1);
            items[active]?.classList.add("is-active");
          }, 1100);
        }
      }

      if (typeof progressModal.showModal === "function") {
        if (!progressModal.open) progressModal.showModal();
      } else progressModal.setAttribute("open", "");
      document.body.classList.add("dialog-open");
      progressModal.oncancel = (cancelEvent) => { if (busy) cancelEvent.preventDefault(); };

      const op = progressOpFor(form);
      if (window.EventSource && /^[a-f0-9-]{36}$/.test(op)) {
        source = new EventSource(`/api/progress/${op}`);
        source.addEventListener("progress", (messageEvent) => {
          let data = null;
          try { data = JSON.parse(messageEvent.data); } catch { return; }
          if (!data) return;
          sseSeen = true;
          stopTimer();
          if (data.jobId) backgroundJobId = String(data.jobId);
          if (data.message) logLine(data.message, data.key, data.attempt);
          if (data.percent != null) setMeter(data.percent);
          if (data.stage === "done") {
            if (mode === "background") {
              const jobUrl = data.jobUrl || (backgroundJobId ? `/sync-jobs/${backgroundJobId}` : location.href);
              finish("ok", data.message || "The job finished.", jobUrl, "Open the job", {
                restartUrl: data.restartRequired && data.restartUrl ? data.restartUrl : "",
              });
            } else {
              if (title && !progressSource.dataset.progressDoneTitle && !form.dataset.progressDoneTitle) title.textContent = "Complete";
              if (kicker) kicker.textContent = "Complete";
            }
          }
          if (data.stage === "error") {
            const hasJob = Boolean(data.jobUrl || backgroundJobId);
            const errorUrl = data.jobUrl || (backgroundJobId ? `/sync-jobs/${backgroundJobId}` : location.href);
            if (data.rolledBack) {
              finish("rolledback", data.message || "The apply was undone.", errorUrl, hasJob ? "Open the job" : "Reload page", { ready: data.restartedReady });
            } else {
              finish("error", data.message || "The operation failed.", errorUrl, hasJob ? "Open the job" : "Reload page");
            }
          }
        });
        source.addEventListener("error", () => {
          // The HTTP request still drives completion; close quietly.
          closeSource();
        });
      }

      const pollJob = (jobId) => {
        stopPoll();
        pollTimer = window.setInterval(async () => {
          if (finished) { stopPoll(); return; }
          try {
            const response = await fetch(`/api/sync-jobs/${jobId}`, { headers: { accept: "application/json" } });
            if (!response.ok) return;
            const data = await response.json();
            if (!["succeeded", "failed", "rolled_back", "cancelled"].includes(data.status)) return;
            stopPoll();
            if (data.status === "succeeded") {
              finish("ok", data.restartRequired ? "Applied; restart required." : "The job finished and the server is ready.", data.jobUrl, "Open the job", { restartUrl: data.restartUrl || "" });
            } else if (data.status === "rolled_back") {
              finish("rolledback", data.result?.error || "The apply was undone.", data.jobUrl, "Open the job", { ready: data.result?.restarted_ready !== false });
            } else {
              finish("error", data.result?.error || "The job failed.", data.jobUrl, "Open the job");
            }
          } catch {}
        }, 3000);
      };

      if (mode === "background") {
        try {
          const response = await fetch(action, {
            method: "POST",
            body: new URLSearchParams(new FormData(form)),
            redirect: "follow",
            headers: { "X-Requested-With": "fetch" },
          });
          let data = null;
          try { data = await response.json(); } catch { data = null; }
          if (response.status === 404) {
            return finish("error", "This page is out of date. Reload it and try again.", location.href, "Reload the page");
          }
          if (!response.ok || !data?.ok) {
            return finish("error", data?.error || `The server returned ${response.status}.`, location.href, "Reload the page");
          }
          if (finished) return;
          backgroundJobId = String(data.jobId || "");
          if (data.jobUrl && cont) cont.href = data.jobUrl;
          if (message) message.textContent = "The job is running in the background. You can keep this tab open or follow it from the job page.";
          pollJob(backgroundJobId);
        } catch (err) {
          finish("error", err.message || "The request could not reach the server.", location.href, "Reload the page");
        } finally {
          topFinish();
        }
        return;
      }

      if (mode === "upload") {
        let uploadToken = "";
        const sendUpload = (retried = false) => {
          if (retried) topStart();
          const xhr = new XMLHttpRequest();
          xhr.open("POST", action, true);
          xhr.setRequestHeader("X-Requested-With", "fetch");
          if (uploadToken) xhr.setRequestHeader("X-CSRF-Token", uploadToken);
          xhr.upload.addEventListener("progress", (progressEvent) => {
            if (!progressEvent.lengthComputable) return;
            const percent = Math.round((progressEvent.loaded / progressEvent.total) * 55);
            setMeter(percent);
            if (message) message.textContent = `Uploading the archive · ${Math.round((progressEvent.loaded / progressEvent.total) * 100)}%`;
          });
          xhr.addEventListener("load", async () => {
            topFinish();
            const finalUrl = xhr.responseURL || location.href;
            if (xhr.status >= 400) {
              let detail = `The server returned ${xhr.status}.`;
              let doc = null;
              try {
                doc = new DOMParser().parseFromString(xhr.responseText, "text/html");
                detail = doc.querySelector(".error-box")?.textContent.trim() || detail;
              } catch {}
              if (xhr.status === 404 && !retried) {
                action = new URL("upload", location.href).toString();
                if (message) message.textContent = "Retrying the upload on the canonical endpoint…";
                lastPercent = 0;
                setMeter(0);
                sendUpload(true);
                return;
              }
              if (xhr.status === 403) {
                const title = doc?.querySelector(".state-title")?.textContent.trim() || "";
                if (/^Admins only$/i.test(title)) {
                  return finish("error", "Only an admin can import a pack. Sign in with an admin account.", "/login", "Sign in");
                }
                // A stale token is recoverable: read a fresh one from a new
                // upload page and retry once without losing the chosen file.
                if (!retried) {
                  const token = await refreshCsrfToken(form);
                  if (token) {
                    uploadToken = token;
                    if (message) message.textContent = "Session token refreshed. Retrying the upload…";
                    lastPercent = 0;
                    setMeter(0);
                    sendUpload(true);
                    return;
                  }
                  return finish("error", "Your session expired. Sign in again, then upload the pack.", "/login", "Sign in");
                }
                detail = "Your session or form token expired. Reload the import page, then upload the pack again.";
                return finish("error", detail, "/imports/new", "Reload the import page");
              }
              if (xhr.status === 404) {
                detail = `The server returned 404 for ${new URL(action, location.href).pathname}. Reload the import page and try again.`;
                return finish("error", detail, "/imports/new", "Reload the import page");
              }
              return finish("error", detail, finalUrl, "Reload the page");
            }
            let successText = "";
            try {
              const doc = new DOMParser().parseFromString(xhr.responseText, "text/html");
              successText = doc.querySelector(".flash-ok")?.textContent.trim() || "";
            } catch {}
            finish("ok", successText || "The import is done.", finalUrl, progressSource.dataset.progressDoneLabel || form.dataset.progressDoneLabel || "Preview");
          });
          xhr.addEventListener("error", () => {
            topFinish();
            finish("error", "The upload could not reach the server.", location.href, "Reload the page");
          });
          xhr.send(new FormData(form));
        };
        // Start immediately with the token already in the form. A rejected
        // request refreshes it and retries, so a valid session never waits.
        const csrfField = form.querySelector('input[name="_csrf"]');
        uploadToken = csrfField?.value || "";
        sendUpload();
        return;
      }

      if (mode === "download") {
        // The server answers a fetch submit with the export URL instead of a
        // redirect, so the dialog can finish and the file still downloads.
        try {
          const response = await fetch(action, {
            method: "POST",
            body: new URLSearchParams(new FormData(form)),
            redirect: "follow",
            headers: { "X-Requested-With": "fetch" },
          });
          let data = null;
          try { data = await response.json(); } catch { data = null; }
          if (!response.ok || !data?.ok) {
            return finish("error", data?.error || `The server returned ${response.status}.`, location.href, "Reload the page");
          }
          const counts = data.counts || {};
          const summary = `${counts.files ?? 0} index files and ${counts.overrides ?? 0} overrides ready.`;
          finish("ok", summary, data.url, progressSource.dataset.progressDoneLabel || form.dataset.progressDoneLabel || "Download the file");
          const link = document.createElement("a");
          link.href = data.url;
          link.download = "";
          document.body.appendChild(link);
          link.click();
          link.remove();
        } catch (err) {
          finish("error", err.message || "The request could not reach the server.", location.href, "Reload the page");
        } finally {
          topFinish();
        }
        return;
      }

      let requestUrl = action;
      // These forms are plain urlencoded writes. FormData would switch the
      // request to multipart, which the server does not parse for them.
      let requestInit = { method: "POST", body: new URLSearchParams(new FormData(form)), redirect: "follow", headers: { "X-Requested-With": "fetch" } };
      if (mode === "nav") {
        const url = new URL(action, location.href);
        url.search = "";
        for (const [key, value] of new FormData(form)) {
          if (value !== "") url.searchParams.append(key, value);
        }
        requestUrl = url.toString();
        requestInit = { method: "GET", redirect: "follow", headers: { "X-Requested-With": "fetch" } };
      }

      try {
        const response = await fetch(requestUrl, requestInit);
        const finalUrl = response.url || location.href;
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, "text/html");
        const successText = doc.querySelector(".flash-ok")?.textContent.trim() || "";
        const errorText = doc.querySelector(".flash-error")?.textContent.trim() || "";
        const jobMarker = doc.querySelector("[data-job-status]");
        const jobStatus = jobMarker?.getAttribute("data-job-status") || "";
        const jobReady = jobMarker?.getAttribute("data-job-ready") !== "0";
        if (new URL(finalUrl, location.href).pathname === "/login") {
          return finish("error", "Your session expired. Sign in again.", "/login", "Sign in");
        }
        if (!response.ok) {
          let detail = doc.querySelector(".error-box")?.textContent.trim() || `The server returned ${response.status}.`;
          if (response.status === 403) {
            const title = doc.querySelector(".state-title")?.textContent.trim() || "";
            if (/^Admins only$/i.test(title)) {
              detail = "Only an admin can do that. Sign in with an admin account.";
            } else {
              detail = "Your session or form token expired. Reload the page and try again.";
            }
          }
          return finish("error", detail, finalUrl, "Reload the page");
        }
        if (errorText && jobStatus === "rolled_back") {
          return finish("rolledback", errorText, finalUrl, "Open the job", { ready: jobReady });
        }
        if (errorText) return finish("error", errorText, finalUrl, "Reload the page");
        finish("ok", successText || "The import is done.", finalUrl, progressSource.dataset.progressDoneLabel || form.dataset.progressDoneLabel || "Continue");
        if (mode === "nav" && !navigated) {
          navigated = true;
          window.setTimeout(() => { location.href = finalUrl; }, 550);
        }
      } catch (err) {
        finish("error", err.message || "The request could not reach the server.", location.href, "Reload the page");
      } finally {
        topFinish();
      }
    });
  };

  for (const form of $$("form[data-progress-title]")) {
    if (form.hasAttribute("data-progress-upload")) bindProgress(form, "upload");
    else if (form.hasAttribute("data-progress-nav")) bindProgress(form, "nav");
    else if (form.hasAttribute("data-progress-download")) bindProgress(form, "download");
    else if (form.hasAttribute("data-progress-background")) bindProgress(form, "background");
    else bindProgress(form, "post");
  }

  // --- import pack tree and instance file browser ---------------------------
  const formatBytes = (value) => {
    const size = Number(value) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
    if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
    return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  };
  const formatTreeDate = (value) => {
    if (!value) return "";
    try {
      return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
    } catch { return ""; }
  };
  const TREE_ICONS = {
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.2h8.5A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="3" width="16" height="18" rx="1.4"/><path d="M12 3v4M12 9v2M12 13v2M12 17v2"/></svg>',
    image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4 4 3 3-2.5 4 3.5"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/></svg>',
    jar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3h8v4l2 3v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-9l2-3z"/><path d="M9 14h6"/></svg>',
  };
  const treeIconFor = (name) => {
    const ext = String(name || "").split(".").pop().toLowerCase();
    if (["zip", "mrpack", "7z", "tar", "gz"].includes(ext)) return TREE_ICONS.archive;
    if (["png", "jpg", "jpeg", "webp", "gif", "svg"].includes(ext)) return TREE_ICONS.image;
    if (["json", "toml", "yml", "yaml", "js", "ts", "cfg", "conf", "properties", "mcmeta", "txt", "md"].includes(ext)) return TREE_ICONS.code;
    if (ext === "jar") return TREE_ICONS.jar;
    return TREE_ICONS.file;
  };

  const renderFileTree = (container, nodes, options = {}) => {
    const formId = options.formId || "";
    const selectable = Boolean(options.selectable);
    const summaryCount = options.countEl;
    const summarySize = options.sizeEl;
    const root = document.createElement("div");
    root.className = "tree-root";
    const selectableFiles = [];

    const updateSummary = () => {
      if (!selectable) return;
      const picked = selectableFiles.filter((entry) => entry.box.checked);
      const total = picked.reduce((sum, entry) => sum + (entry.node.size || 0), 0);
      if (summaryCount) summaryCount.textContent = `${picked.length} file${picked.length === 1 ? "" : "s"} selected`;
      if (summarySize) summarySize.textContent = picked.length ? formatBytes(total) : "";
    };

    const makeRow = (node, depth, childrenWrap) => {
      const row = document.createElement("div");
      row.className = `tree-row ${node.type === "folder" ? "is-folder" : "is-file"}`;
      row.style.setProperty("--depth", depth);
      const isFolder = node.type === "folder";
      if (isFolder) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "tree-toggle";
        toggle.setAttribute("aria-label", `${node.name} folder`);
        toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
        row.appendChild(toggle);
      } else {
        row.appendChild(Object.assign(document.createElement("span"), { className: "tree-toggle" }));
      }
      let box = null;
      if (selectable && (node.type === "folder" || node.selectable)) {
        box = document.createElement("input");
        box.type = "checkbox";
        box.className = "tree-check";
        if (selectable && formId) box.setAttribute("form", formId);
        row.appendChild(box);
      } else if (selectable && node.project) {
        box = document.createElement("input");
        box.type = "checkbox";
        box.className = "tree-check";
        box.checked = true;
        box.disabled = true;
        row.appendChild(box);
      } else {
        row.appendChild(Object.assign(document.createElement("span"), { className: "tree-check-spacer" }));
      }
      const icon = document.createElement("span");
      icon.className = "tree-ico";
      icon.innerHTML = isFolder ? TREE_ICONS.folder : treeIconFor(node.name);
      row.appendChild(icon);
      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = node.name;
      row.appendChild(name);
      if (node.project) {
        const badge = document.createElement("span");
        badge.className = "tree-badge";
        badge.textContent = "Project";
        row.appendChild(badge);
      }
      if (node.indexed) {
        const badge = document.createElement("span");
        badge.className = "tree-badge muted";
        badge.textContent = "index";
        row.appendChild(badge);
      }
      const size = document.createElement("span");
      size.className = "tree-size";
      const count = node.count || 0;
      size.textContent = isFolder ? `${count} item${count === 1 ? "" : "s"}` : formatBytes(node.size);
      row.appendChild(size);
      const date = document.createElement("span");
      date.className = "tree-date";
      date.textContent = formatTreeDate(node.modified_at);
      row.appendChild(date);
      if (options.links && node.type === "file") {
        const actions = document.createElement("span");
        actions.className = "tree-links";
        if (node.view_url) {
          const view = document.createElement("a");
          view.href = node.view_url;
          view.target = "_blank";
          view.rel = "noopener";
          view.textContent = "View";
          actions.appendChild(view);
        }
        if (node.download_url) {
          const download = document.createElement("a");
          download.href = node.download_url;
          download.textContent = "Download";
          actions.appendChild(download);
        }
        row.appendChild(actions);
      }
      childrenWrap.appendChild(row);

      const entry = { node, box, row, children: [], allBoxes: [] };
      if (node.type === "folder") {
        const kids = document.createElement("div");
        kids.className = "tree-children";
        kids.hidden = depth > 0;
        childrenWrap.appendChild(kids);
        row.querySelector(".tree-toggle")?.addEventListener("click", () => {
          kids.hidden = !kids.hidden;
          row.classList.toggle("is-open", !kids.hidden);
        });
        for (const child of node.children || []) {
          entry.children.push(makeRow(child, depth + 1, kids));
        }
        entry.allBoxes = entry.children.flatMap((child) => (child.type === "folder" ? child.allBoxes : child.box ? [child.box] : []));
        if (box) {
          const hasProjectFiles = entry.children.some((child) => child.type === "file" || (child.type === "folder" && child.allBoxes.length === 0));
          box.disabled = entry.allBoxes.length === 0;
          const checked = entry.allBoxes.filter((item) => item.checked).length;
          box.checked = entry.allBoxes.length > 0 ? checked === entry.allBoxes.length : hasProjectFiles;
          box.indeterminate = checked > 0 && checked < entry.allBoxes.length;
          box.addEventListener("change", () => {
            for (const child of entry.allBoxes) child.checked = box.checked;
            box.indeterminate = false;
            refreshParents(container);
            updateSummary();
          });
        }
      } else if (box && selectable && node.selectable) {
        box.name = "files";
        box.value = node.path;
        selectableFiles.push({ box, node });
        box.checked = Boolean(node.defaultChecked);
        box.addEventListener("change", () => { refreshParents(container); updateSummary(); });
      }
      return entry;
    };

    const rootEntry = { type: "folder", children: [], box: null, allBoxes: [] };
    for (const node of nodes) rootEntry.children.push(makeRow(node, 0, root));
    container.replaceChildren(root);

    const refreshParents = (scope) => {
      const walk = (entry) => {
        for (const child of entry.children) if (child.type === "folder") walk(child);
        if (entry.box) {
          const all = entry.allBoxes || [];
          const checked = all.filter((item) => item.checked).length;
          const hasProjectFiles = entry.children.some((child) => child.type === "file" || (child.type === "folder" && child.allBoxes.length === 0));
          entry.box.checked = all.length > 0 ? checked === all.length : hasProjectFiles;
          entry.box.indeterminate = checked > 0 && checked < all.length;
        }
      };
      walk({ children: rootEntry.children, box: null, allBoxes: [] });
      void scope;
    };

    const setAll = (value) => {
      for (const entry of selectableFiles) entry.box.checked = value;
      refreshParents(container);
      updateSummary();
    };
    const scope = container.closest(".panel") || document;
    for (const button of $$("[data-tree-select]", scope)) {
      button.addEventListener("click", () => setAll(button.dataset.treeSelect === "all"));
    }
    updateSummary();
  };

  for (const container of $$("[data-import-tree]")) {
    const source = $(container.dataset.treeSource || "");
    if (!source) continue;
    let nodes = [];
    try { nodes = JSON.parse(source.textContent || "[]"); } catch { nodes = []; }
    const panel = container.closest(".panel") || document;
    renderFileTree(container, nodes, {
      formId: "import-confirm-form",
      selectable: true,
      countEl: $("[data-tree-count]", panel),
      sizeEl: $("[data-tree-size]", panel),
    });
  }

  for (const container of $$("[data-file-tree]")) {
    const source = $(container.dataset.treeSource || "");
    if (!source) continue;
    let nodes = [];
    try { nodes = JSON.parse(source.textContent || "[]"); } catch { nodes = []; }
    renderFileTree(container, nodes, { selectable: false, links: true });
  }

  // --- change project version ------------------------------------------------
  const versionModal = $("#version-modal");
  if (versionModal) {
    const versionForm = $("#version-form");
    const versionList = $("#version-list");
    const versionSearch = $("#version-search");
    const versionAll = $("#version-all");
    const versionSubmit = $("#version-submit");
    const versionError = $("#version-error");
    const versionTitle = $("#version-modal-title");
    const versionSub = $("#version-modal-sub");
    let versionButton = null;
    const versionCache = new Map();

    const versionDate = (value) => {
      if (!value) return "";
      try { return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value)); }
      catch { return ""; }
    };

    const renderVersions = (data) => {
      if (!versionList) return;
      versionList.replaceChildren();
      if (versionSubmit) versionSubmit.disabled = true;
      if (versionError) {
        versionError.hidden = !data?.error;
        versionError.textContent = data?.error || "";
      }
      const versions = data?.versions || [];
      if (!versions.length) {
        const empty = document.createElement("div");
        empty.className = "version-empty";
        empty.textContent = data?.error || "No version fits this instance.";
        versionList.appendChild(empty);
        return;
      }
      for (const version of versions) {
        const selected = version.version_id === data.installed_version_id;
        const installable = Boolean(version.download_url) && !selected;
        const label = document.createElement("label");
        label.className = "version-option";
        label.dataset.search = `${version.version || ""} ${version.channel || ""} ${(version.mc_versions || []).join(" ")} ${(version.loaders || []).join(" ")} ${version.file_name || ""}`.toLowerCase();
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "version_id";
        radio.value = version.version_id || "";
        radio.disabled = !installable;
        radio.addEventListener("change", () => {
          for (const row of versionList.querySelectorAll(".version-option")) row.classList.remove("is-selected");
          label.classList.add("is-selected");
          if (versionSubmit) versionSubmit.disabled = false;
        });
        const main = document.createElement("span");
        main.className = "version-main";
        const name = document.createElement("span");
        name.className = "version-name";
        name.textContent = version.version || version.version_id || "Unknown version";
        if (version.channel) {
          const channel = document.createElement("span");
          channel.className = `pill ${version.channel === "release" ? "pos" : version.channel === "beta" ? "warn" : "info"}`;
          channel.textContent = version.channel;
          name.appendChild(channel);
        }
        if (selected) {
          const installed = document.createElement("span");
          installed.className = "pill muted";
          installed.textContent = "Installed";
          name.appendChild(installed);
        }
        if (version.cached) {
          const cached = document.createElement("span");
          cached.className = "pill muted";
          cached.textContent = "Cached";
          name.appendChild(cached);
        }
        const meta = document.createElement("span");
        meta.className = "version-meta";
        if (version.mc_versions?.length) meta.append(document.createTextNode(version.mc_versions.join(", ")));
        if (version.loaders?.length) meta.append(document.createTextNode(` · ${version.loaders.join(", ")}`));
        if (version.published_at) meta.append(document.createTextNode(` · ${versionDate(version.published_at)}`));
        main.append(name, meta);
        if (version.file_name) {
          const file = document.createElement("span");
          file.className = "version-file";
          file.textContent = version.file_name;
          main.appendChild(file);
        }
        label.append(radio, main);
        versionList.appendChild(label);
      }
    };

    const loadVersions = async (all) => {
      if (!versionButton || !versionList) return;
      const url = `${versionButton.dataset.versionUrl}${all ? "?channels=all" : ""}`;
      versionList.innerHTML = '<div class="version-empty">Loading versions…</div>';
      if (versionError) { versionError.hidden = true; versionError.textContent = ""; }
      if (versionSubmit) versionSubmit.disabled = true;
      try {
        let data = versionCache.get(url);
        if (!data) {
          const response = await fetch(url, { headers: { "X-Requested-With": "fetch" }, cache: "no-store" });
          if (!response.ok) throw new Error(`The server returned ${response.status}.`);
          data = await response.json();
          versionCache.set(url, data);
        }
        renderVersions(data);
      } catch (err) {
        versionList.innerHTML = `<div class="version-empty">${err.message || "Could not load versions."}</div>`;
      }
    };

    const openVersionPicker = (button) => {
      versionButton = button;
      const name = button.dataset.modName || "this project";
      if (versionTitle) versionTitle.textContent = `Change ${name}`;
      if (versionSub) versionSub.textContent = "Pick a build that fits this instance. The file is downloaded and replaces the stored copy.";
      if (versionForm) {
        versionForm.action = button.dataset.action || "";
        versionForm.dataset.progressTitle = `Changing ${name}`;
      }
      if (versionSearch) versionSearch.value = "";
      if (versionAll) versionAll.checked = false;
      if (versionModal.open) versionModal.close();
      versionModal.showModal();
      loadVersions(false);
    };

    for (const button of $$("[data-version-change]")) {
      button.addEventListener("click", () => openVersionPicker(button));
    }
    for (const close of $$("[data-version-close]", versionModal)) {
      close.addEventListener("click", () => versionModal.close());
    }
    versionSearch?.addEventListener("input", () => {
      const needle = versionSearch.value.trim().toLowerCase();
      for (const row of versionList?.querySelectorAll(".version-option") || []) {
        row.hidden = Boolean(needle) && !row.dataset.search.includes(needle);
      }
    });
    versionAll?.addEventListener("change", () => loadVersions(versionAll.checked));
    versionForm?.addEventListener("submit", () => {
      // The progress dialog takes over from here.
      if (versionModal.open) versionModal.close();
    });
    versionModal.addEventListener("close", () => {
      versionButton = null;
      versionCache.clear();
      if (versionForm) versionForm.dataset.progressTitle = "Changing the version";
    });
  }

  // --- copy buttons ----------------------------------------------------------
  for (const button of $$("[data-copy]")) {
    button.addEventListener("click", async () => {
      const value = button.dataset.copy || "";
      try {
        await navigator.clipboard.writeText(value);
        button.classList.add("is-copied");
        const label = $("[data-copy-label]", button);
        const before = label?.textContent;
        if (label) label.textContent = "Copied";
        setTimeout(() => {
          button.classList.remove("is-copied");
          if (label && before) label.textContent = before;
        }, 1600);
      } catch {
        /* clipboard is a convenience, never a requirement */
      }
    });
  }

  // --- live scope preview on the instance form -------------------------------
  const scopePreview = $("[data-scope-preview]");
  if (scopePreview) {
    const loaderNames = { forge: "Forge", fabric: "Fabric", neoforge: "NeoForge", quilt: "Quilt", plugin: "Plugin" };
    const update = () => {
      const mc = $('[data-scope-field="mc"]');
      const loader = $('[data-scope-field="loader"]');
      const loaderVersion = $('[data-scope-field="loaderVersion"]');
      const outMc = $('[data-scope-output="mc"]', scopePreview);
      const outLoader = $('[data-scope-output="loader"]', scopePreview);
      if (outMc) outMc.textContent = mc?.value.trim() || "—";
      if (outLoader) {
        const name = loaderNames[loader?.value] || loader?.value || "Loader";
        outLoader.textContent = `${name}${loaderVersion?.value.trim() ? ` ${loaderVersion.value.trim()}` : ""}`;
      }
    };
    for (const field of $$("[data-scope-field]")) {
      field.addEventListener("input", update);
      field.addEventListener("change", update);
    }
    update();
  }

  // --- version picker fills the single POST form -----------------------------
  for (const form of $$("[data-version-form]")) {
    form.addEventListener("submit", (event) => {
      const picked = form.querySelector('input[name="picked"]:checked');
      if (!picked) {
        event.preventDefault();
        return;
      }
      const fields = {
        installed_version: "version",
        installed_version_id: "versionId",
        file_name: "file",
        file_sha1: "sha1",
        file_sha512: "sha512",
        file_size: "size",
        published_at: "published",
        channel: "channel",
        mc_versions: "mc",
        loaders: "loaders",
        changelog_url: "changelog",
        download_page_url: "download",
        download_url: "downloadUrl",
      };
      for (const [name, key] of Object.entries(fields)) {
        const input = form.querySelector(`input[name="${name}"]`);
        if (input) input.value = picked.dataset[key] || "";
      }
    }, true);
  }

  // --- twelve-month updates and downloads chart ------------------------------
  const chart = $("#monthly-chart");
  if (chart && window.Charts) {
    const labels = (chart.dataset.labels || "").split(",").filter(Boolean);
    const updates = (chart.dataset.updates || "").split(",").map((n) => Number(n) || 0);
    const downloads = (chart.dataset.downloads || "").split(",").map((n) => Number(n) || 0);
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!labels.length || chart.clientWidth < 80) return;
        if (!updates.some(Boolean) && !downloads.some(Boolean)) {
          chart.innerHTML = '<p class="chart-empty">No update or download history yet. Checks and downloaded updates fill this chart.</p>';
          return;
        }
        window.Charts.line(chart, {
          labels,
          series: [
            { name: "Updates", values: updates },
            { name: "Downloads", values: downloads },
          ],
          height: window.innerWidth <= 560 ? 186 : 230,
          format: window.Charts.fmt.int,
          xAt: window.innerWidth <= 560 ? [0, 4, 8, labels.length - 1] : [0, 2, 4, 6, 8, labels.length - 1],
        });
      });
    };
    draw();
    new ResizeObserver(draw).observe(chart);
  }

  // --- notification badge refresh -------------------------------------------
  const poll = $("[data-notif-poll]");
  if (poll) {
    const badge = $("[data-notif-badge]", poll);
    const tick = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/notifications", { headers: { accept: "application/json" } });
        if (!response.ok) return;
        const data = await response.json();
        if (!badge) return;
        badge.textContent = data.unread > 99 ? "99+" : String(data.unread);
        badge.hidden = !data.unread;
        poll.classList.toggle("has-unread", data.unread > 0);
        window.MWRefreshNotifications?.();
      } catch {
        /* a dropped poll is not an error the user needs */
      }
    };
    setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) tick();
    });
  }

  // --- scheduler status (realtime event + polling fallback) -----------------
  const schedulerCard = $("[data-scheduler-card]");
  const schedulerTitle = schedulerCard ? $("[data-scheduler-title]", schedulerCard) : null;
  const schedulerCopy = schedulerCard ? $("[data-scheduler-copy]", schedulerCard) : null;
  const schedulerDot = schedulerCard ? $("[data-scheduler-dot]", schedulerCard) : null;
  function schedulerCountdown(iso) {
    if (!iso) return "";
    const ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms)) return "";
    if (ms <= 0) return "in a moment";
    const minutes = Math.round(ms / 60000);
    if (minutes < 60) return `in ${Math.max(1, minutes)} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours < 24) return `in ${hours} h${rest ? ` ${rest} min` : ""}`;
    return `in ${Math.floor(hours / 24)} d ${hours % 24} h`;
  }
  function applyScheduler(state = {}) {
    if (!schedulerCard) return;
    if (schedulerDot) {
      schedulerDot.classList.remove("live", "busy", "warn", "bad");
      schedulerDot.classList.add(state.running ? "busy" : "live");
    }
    if (schedulerTitle) schedulerTitle.textContent = state.running ? "Checking now" : "Watcher armed";
    if (schedulerCopy) {
      schedulerCopy.textContent = state.running
        ? "Results land as they finish"
        : state.nextRun ? `Next check ${schedulerCountdown(state.nextRun)}` : "Waiting for the next interval";
    }
  }
  const refreshScheduler = async () => {
    if (!schedulerCard || document.hidden) return;
    try {
      const response = await fetch("/api/scheduler", { headers: { accept: "application/json" } });
      if (!response.ok) return;
      applyScheduler(await response.json());
    } catch {}
  };
  window.MWScheduler = { apply: applyScheduler, refresh: refreshScheduler };
  if (schedulerCard) {
    refreshScheduler();
    window.setInterval(refreshScheduler, 60_000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshScheduler(); });
  }

  // --- selection that survives search, filters and pagination ----------------
  const zipForm = $("#zip-form");
  if (zipForm) {
    const selectionTray = $("[data-selection-tray]");
    const instanceId = selectionTray?.dataset.instanceId || "unknown";
    const storageKey = `mw-selection-${instanceId}`;
    const selected = new Map();
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) || "{}");
      for (const [id, name] of Object.entries(stored)) selected.set(String(id), String(name));
    } catch {}
    const selectAll = $("[data-select-all]");
    const zipSubmit = $("[data-zip-submit]");
    const zipLabel = $("[data-zip-label]");
    const trayCount = $("[data-selection-count]", selectionTray);
    const trayChips = $("[data-selection-chips]", selectionTray);
    const clearSelection = $("[data-selection-clear]", selectionTray);

    const saveSelection = () => {
      try { sessionStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(selected))); } catch {}
    };
    const visibleBoxes = () => $$(".mod-select[data-mod-select]");
    const syncForm = () => {
      const form = $("#zip-form");
      if (!form) return;
      for (const old of form.querySelectorAll("input[data-selection-input]")) old.remove();
      for (const id of selected.keys()) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = "mod_ids";
        input.value = id;
        input.dataset.selectionInput = "1";
        form.appendChild(input);
      }
    };
    const syncBoxes = () => {
      for (const box of visibleBoxes()) box.checked = selected.has(String(box.dataset.modId));
    };
    const syncToolbar = () => {
      const count = selected.size;
      if (zipSubmit) zipSubmit.disabled = count === 0;
      if (zipLabel) zipLabel.textContent = count ? `Download selected (${count})` : "Download selected";
      const boxes = visibleBoxes();
      const checked = boxes.filter((box) => box.checked).length;
      if (selectAll) {
        selectAll.checked = boxes.length > 0 && checked === boxes.length;
        selectAll.indeterminate = checked > 0 && checked < boxes.length;
      }
    };
    const renderTray = () => {
      if (!selectionTray) return;
      selectionTray.hidden = selected.size === 0;
      if (trayCount) trayCount.textContent = String(selected.size);
      if (!trayChips) return;
      trayChips.replaceChildren();
      for (const [id, name] of selected) {
        const chip = document.createElement("span");
        chip.className = "selection-chip";
        const label = document.createElement("span");
        label.textContent = name || `#${id}`;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Remove ${name || id} from the selection`);
        remove.addEventListener("click", () => {
          selected.delete(id);
          syncSelection();
        });
        chip.append(label, remove);
        trayChips.appendChild(chip);
      }
    };
    const syncSelection = () => {
      saveSelection();
      syncForm();
      syncBoxes();
      syncToolbar();
      renderTray();
    };
    const bindSelection = () => {
      for (const box of visibleBoxes()) {
        if (box.dataset.selectionBound === "1") continue;
        box.dataset.selectionBound = "1";
        box.addEventListener("change", () => {
          const id = String(box.dataset.modId);
          if (box.checked) selected.set(id, box.dataset.modName || "");
          else selected.delete(id);
          syncSelection();
        });
      }
      syncSelection();
    };

    selectAll?.addEventListener("change", () => {
      for (const box of visibleBoxes()) {
        const id = String(box.dataset.modId);
        if (selectAll.checked) selected.set(id, box.dataset.modName || "");
        else selected.delete(id);
      }
      syncSelection();
    });
    clearSelection?.addEventListener("click", () => {
      selected.clear();
      syncSelection();
    });
    document.addEventListener("mw:results-replaced", bindSelection);
    bindSelection();
  }

  // --- "/" focuses the topbar search ----------------------------------------
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = document.activeElement?.tagName;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    const search = $("[data-global-search]");
    if (!search) return;
    event.preventDefault();
    search.focus();
  });

  // --- icon fallback ---------------------------------------------------------
  // Some Modrinth projects have no square icon. Swap the broken image for the
  // same initials tile the server renders when no icon URL exists at all.
  document.addEventListener("error", (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    if (image.classList.contains("notif-art-img")) { image.hidden = true; return; }
    if (image.classList.contains("author-avatar")) {
      const fallback = document.createElement("span");
      fallback.className = "author-avatar fallback";
      fallback.setAttribute("aria-hidden", "true");
      fallback.textContent = image.dataset.fallback || "?";
      image.replaceWith(fallback);
      return;
    }
    if (image.classList.contains("mod-icon")) {
      const fallback = document.createElement("span");
      fallback.className = "mod-icon fallback";
      fallback.textContent = image.dataset.fallback || "?";
      image.replaceWith(fallback);
      return;
    }
    const avatar = image.closest(".avatar");
    if (avatar) {
      avatar.textContent = image.dataset.fallback || "?";
      return;
    }
    const resultIcon = image.closest(".result-icon");
    if (resultIcon) resultIcon.textContent = image.dataset.fallback || "?";
  }, true);

  // --- preview a chosen image before its form is submitted -------------------
  for (const input of $$("input[type='file'][data-image-input]")) {
    const form = input.closest("form");
    const preview = form?.querySelector("[data-image-preview]");
    if (!form || !preview) continue;
    const clear = form.querySelector("[data-image-clear]");
    const note = form.querySelector("[data-image-note]");
    const error = form.querySelector("[data-image-error]");
    const original = preview.innerHTML;
    const initial = preview.querySelector(".avatar, .instance-photo, .instance-mark");
    const box = initial?.getBoundingClientRect();
    const radius = initial ? getComputedStyle(initial).borderRadius : "10px";
    let objectUrl = "";
    const setError = (text) => {
      if (!error) return;
      error.hidden = !text;
      error.textContent = text || "";
    };
    const reset = () => {
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = ""; }
      preview.innerHTML = original;
      if (clear) clear.hidden = true;
      if (note) note.hidden = true;
      setError("");
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return reset();
      const max = Number(input.dataset.maxBytes) || 2 * 1024 * 1024;
      const typeOk = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"].includes(file.type)
        || /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name);
      if (!typeOk) {
        input.value = "";
        reset();
        setError("Use a PNG, JPG, WebP, GIF or SVG image.");
        return;
      }
      if (file.size > max) {
        input.value = "";
        reset();
        setError(`That image is larger than ${Math.round(max / 1048576)} MB.`);
        return;
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const img = document.createElement("img");
      img.className = "image-preview-img";
      img.alt = "";
      img.src = objectUrl = URL.createObjectURL(file);
      img.style.width = `${box?.width || 72}px`;
      img.style.height = `${box?.height || 72}px`;
      img.style.borderRadius = radius;
      preview.replaceChildren(img);
      if (clear) clear.hidden = false;
      if (note) note.hidden = false;
      setError("");
    });
    clear?.addEventListener("click", () => {
      input.value = "";
      reset();
      input.focus({ preventScroll: true });
    });
  }

  // --- a running sync job page refreshes itself ------------------------------
  const jobMarker = document.querySelector("[data-job-status]");
  if (jobMarker && ["queued", "running"].includes(jobMarker.dataset.jobStatus)) {
    window.setTimeout(() => location.reload(), 3000);
  }

  // --- mark page ready (enables hover transitions only after load) ----------
  requestAnimationFrame(() => document.body.classList.add("is-ready"));
})();
