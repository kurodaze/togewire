(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k.startsWith("aria-") || k === "role" || k.startsWith("data-")) node.setAttribute(k, String(v));
      else node[k] = v;
    }
    for (const c of children) {
      if (c !== undefined && c !== null && c !== false && c !== "") node.append(c);
    }
    return node;
  };
  const triggerDownload = (href, filename = "") => {
    const a = el("a", { href, download: filename, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
  };

  // Codes, not text, so a crafted link cannot show its own message here.
  const NOTICES = new Map([
    ["paired", "Paired with Spotify"],
    ["disconnected", "Disconnected from Spotify"],
    ["bad_bitrate", "Invalid audio quality"],
    ["togematch_ok", "Connected"],
    ["togematch_failed", "Connection failed"],
    ["save_failed", "Couldn't save the settings"],
  ]);
  const notice = NOTICES.get(new URLSearchParams(window.location.search).get("n"));
  if (notice) alert(notice);
  if (window.location.search) {
    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  }

  for (const sw of document.querySelectorAll(".field > .switch")) {
    const input = sw.querySelector('input[type="checkbox"]');
    const state = sw.querySelector(".switch-state");
    if (!input || !state) continue;
    const sync = () => {
      state.textContent = input.checked ? "On" : "Off";
    };
    input.addEventListener("change", sync);
    sync();
  }

  const flashSectionNote = (el, text, state = "", ms = 1500) => {
    const heading = el && el.closest(".section")?.querySelector("h2");
    if (!heading) return;
    if (heading._noteTimer) {
      clearTimeout(heading._noteTimer);
      heading._noteTimer = null;
    }
    heading.querySelector(".saved")?.remove();
    const note = document.createElement("span");
    note.className = state ? `saved is-${state}` : "saved";
    note.textContent = text;
    heading.append(note);
    if (ms > 0) {
      heading._noteTimer = setTimeout(() => {
        note.remove();
        heading._noteTimer = null;
      }, ms);
    }
  };

  const redirectIfLoggedOut = (res) => {
    if (res && res.redirected && res.url && res.url.includes("/admin/login")) {
      window.location.href = res.url;
      return true;
    }
    return false;
  };

  // Settings save as they change, like the player switch: no Save button to miss.
  for (const form of document.querySelectorAll("#settings-form, #togematch-form")) {
    const isTogematch = form.id === "togematch-form";
    let lastSubmitted = new URLSearchParams(new FormData(form)).toString();
    const save = async (field, force = false) => {
      const target = field || form.querySelector("input, select");
      if (!form.reportValidity()) return;
      const body = new URLSearchParams(new FormData(form));
      const serialized = body.toString();
      if (!force && serialized === lastSubmitted) return;
      lastSubmitted = serialized;
      let testingTimer = null;
      if (isTogematch && form.querySelector("#togematch_api")?.value.trim()) {
        // Delay "Testing..." so fast LAN responses go straight to the result without flickering.
        testingTimer = setTimeout(() => {
          testingTimer = null;
          flashSectionNote(target, "Testing...", "", 0);
        }, 250);
      }
      let code;
      try {
        const res = await fetch(form.action, { method: "POST", body });
        if (redirectIfLoggedOut(res)) return;
        code = new URL(res.url).searchParams.get("n");
      } catch {
        code = isTogematch ? "togematch_failed" : "save_failed";
      } finally {
        if (testingTimer) clearTimeout(testingTimer);
      }
      if (code === "saved") {
        flashSectionNote(target, "Saved");
      } else if (code === "togematch_ok") {
        flashSectionNote(target, "Connected", "ok", 2500);
      } else if (code === "togematch_failed") {
        flashSectionNote(target, "Connection failed", "err", 3000);
      } else {
        alert(NOTICES.get(code) || NOTICES.get("save_failed"));
      }
    };
    form.addEventListener("change", (e) => save(e.target));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      save(document.activeElement, true);
    });
  }

  const viewCacheBtn = $("view-cache-btn");
  const panelCache = $("panel-cache");
  let openCachePanel = null;
  let leaveCachePanel = () => {};
  if (panelCache) {
    const searchInput = $("cache-search");
    const qualityFilter = $("cache-filter-quality");
    const sourceFilter = $("cache-filter-source");
    const listEl = $("cache-list");
    const emptyEl = $("cache-empty");
    const summaryEl = $("cache-panel-summary");
    const usageTextEl = $("storage-usage-text");
    const previewEl = $("cache-cover-preview");
    const previewImg = $("cache-cover-preview-img");
    const selectionBar = $("cache-selection-bar");
    const selectAllBtn = $("cache-select-all");
    const selectionCountEl = $("cache-selection-count");
    const bulkDownloadBtn = $("cache-bulk-download");
    const bulkDeleteBtn = $("cache-bulk-delete");
    const bulkDownloadForm = $("cache-bulk-download-form");
    const bulkDownloadIdsInput = $("cache-bulk-download-ids");

    let cachedItems = [];
    let visibleItems = [];
    let cacheUsedMb = "0.0";
    let cacheEntries = 0;
    const selectedIds = new Set();
    let anchorId = null;
    let anchorState = true;

    const formatTrackCount = (n) => `${n} ${n === 1 ? "track" : "tracks"}`;
    const formatSize = (bytes) => {
      const n = Number(bytes) || 0;
      if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
      if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
      return `${n} B`;
    };
    const normalizeSourceKey = (src) => {
      const lower = (src || "").toLowerCase();
      if (lower === "librespot" || lower === "spotify") return "spotify";
      if (lower === "ytdlp" || lower === "youtube") return "youtube";
      return "";
    };
    const formatSource = (src) => {
      const key = normalizeSourceKey(src);
      return key === "spotify" ? "Spotify" : key === "youtube" ? "YouTube" : src || "";
    };

    const setSelectOptions = (select, opts) => {
      if (!select) return;
      const current = select.value;
      select.replaceChildren(...opts.map(([value, textContent]) => el("option", { value, textContent })));
      select.value = opts.some(([v]) => v === current) ? current : "";
    };

    const syncFilterOptions = () => {
      const rates = [...new Set(cachedItems.map((x) => x.bitrate).filter(Boolean))].sort(
        (a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0)
      );
      setSelectOptions(qualityFilter, [["", "All qualities"], ...rates.map((r) => [r, `${r} Opus`])]);

      const present = new Set(cachedItems.map((x) => normalizeSourceKey(x.source) || "unknown"));
      const srcOpts = [["", "All sources"]];
      for (const [k, label] of [["spotify", "Spotify"], ["youtube", "YouTube"], ["unknown", "Unknown"]]) {
        if (present.has(k)) srcOpts.push([k, label]);
      }
      setSelectOptions(sourceFilter, srcOpts);
    };

    const syncUsageText = () => {
      if (usageTextEl) {
        usageTextEl.textContent = `${cacheUsedMb} MB used (${formatTrackCount(cacheEntries)})`;
      }
    };

    const hidePreview = () => {
      if (!previewEl) return;
      previewEl.classList.remove("is-visible");
      previewEl.hidden = true;
    };

    const syncSelectionUi = () => {
      const count = selectedIds.size;
      const hasSelection = count > 0;
      if (hasSelection && searchInput && document.activeElement === searchInput) {
        searchInput.blur();
      }
      panelCache.classList.toggle("has-selection", hasSelection);
      if (selectionBar) selectionBar.hidden = !hasSelection;
      if (listEl) {
        for (const row of listEl.children) {
          const isSel = selectedIds.has(row.dataset.trackId);
          row.classList.toggle("is-selected", isSel);
          const cb = row.querySelector(".cache-row-check");
          if (cb) cb.checked = isSel;
        }
      }
      let totalBytes = 0;
      if (hasSelection) {
        for (const item of cachedItems) {
          if (selectedIds.has(item.id)) totalBytes += Number(item.file_size) || 0;
        }
      }
      if (selectionCountEl) {
        selectionCountEl.textContent = hasSelection
          ? `${count} selected (${formatSize(totalBytes)})`
          : "0 selected";
      }
      if (bulkDownloadBtn) bulkDownloadBtn.disabled = !hasSelection;
      if (bulkDeleteBtn) bulkDeleteBtn.disabled = !hasSelection;
      if (selectAllBtn) {
        const allVisibleSelected =
          visibleItems.length > 0 && visibleItems.every((item) => selectedIds.has(item.id));
        selectAllBtn.textContent = allVisibleSelected ? "Deselect all" : "Select all";
        selectAllBtn.disabled = visibleItems.length === 0;
      }
    };

    const clearSelection = () => {
      selectedIds.clear();
      anchorId = null;
      anchorState = true;
      syncSelectionUi();
    };

    leaveCachePanel = () => {
      hidePreview();
      if (selectedIds.size > 0) clearSelection();
    };

    const handleRowSelect = (id, shiftKey) => {
      if (shiftKey && anchorId) {
        const anchorIdx = visibleItems.findIndex((x) => x.id === anchorId);
        const clickedIdx = visibleItems.findIndex((x) => x.id === id);
        if (anchorIdx !== -1 && clickedIdx !== -1) {
          const [start, end] = anchorIdx < clickedIdx ? [anchorIdx, clickedIdx] : [clickedIdx, anchorIdx];
          for (let i = start; i <= end; i += 1) {
            if (anchorState) selectedIds.add(visibleItems[i].id);
            else selectedIds.delete(visibleItems[i].id);
          }
          syncSelectionUi();
          return;
        }
      }
      const next = !selectedIds.has(id);
      if (next) selectedIds.add(id);
      else selectedIds.delete(id);
      anchorId = id;
      anchorState = next;
      syncSelectionUi();
    };

    const showPreview = (anchor, src) => {
      if (!previewEl || !previewImg || !src) return;
      if (previewImg.src !== src) previewImg.src = src;
      const size = 220;
      const pad = 12;
      const rect = anchor.getBoundingClientRect();
      let left = rect.right + 10;
      if (left + size + pad > window.innerWidth) left = rect.left - size - 10;
      left = Math.max(pad, Math.min(left, window.innerWidth - size - pad));
      const top = Math.max(
        pad,
        Math.min(rect.top + rect.height / 2 - size / 2, window.innerHeight - size - pad)
      );
      previewEl.style.left = `${Math.round(left)}px`;
      previewEl.style.top = `${Math.round(top)}px`;
      previewEl.hidden = false;
      requestAnimationFrame(() => {
        if (!previewEl.hidden) previewEl.classList.add("is-visible");
      });
    };

    const deleteCacheIds = async (ids, singleRowBtn = null) => {
      if (ids.length === 0) return;
      const msg =
        ids.length === 1
          ? `Delete "${cachedItems.find((x) => x.id === ids[0])?.name || "track"}" from cache?`
          : `Delete ${ids.length} cached tracks?`;
      if (!confirm(msg)) return;
      if (singleRowBtn) singleRowBtn.disabled = true;
      else if (bulkDeleteBtn) bulkDeleteBtn.disabled = true;
      try {
        const res = singleRowBtn
          ? await fetch(`/admin/cache/${encodeURIComponent(ids[0])}/delete`, { method: "POST" })
          : await fetch("/admin/cache/delete-many", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ids }),
            });
        if (redirectIfLoggedOut(res)) return;
        if (!res.ok) throw new Error("delete failed");
        const data = await res.json();
        const removedSet = new Set(ids);
        cachedItems = cachedItems.filter((x) => !removedSet.has(x.id));
        for (const id of ids) selectedIds.delete(id);
        if (!singleRowBtn) anchorId = null;
        if (typeof data.used_mb === "string") cacheUsedMb = data.used_mb;
        if (typeof data.entries === "number") cacheEntries = data.entries;
        syncUsageText();
        syncFilterOptions();
        renderCacheList();
      } catch {
        if (singleRowBtn) singleRowBtn.disabled = false;
        else syncSelectionUi();
        alert(singleRowBtn ? "Couldn't delete cached track" : "Couldn't delete selected tracks");
      }
    };

    const renderCacheList = () => {
      hidePreview();
      const q = (searchInput ? searchInput.value : "").trim().toLowerCase();
      const quality = qualityFilter ? qualityFilter.value : "";
      const source = sourceFilter ? sourceFilter.value : "";
      const isFiltered = !!(q || quality || source);
      const filtered = isFiltered
        ? cachedItems.filter((item) => {
            if (q && !(item.name || "").toLowerCase().includes(q)) return false;
            if (quality && item.bitrate !== quality) return false;
            if (source && (normalizeSourceKey(item.source) || "unknown") !== source) return false;
            return true;
          })
        : cachedItems;
      visibleItems = filtered;

      if (summaryEl) {
        summaryEl.textContent = isFiltered
          ? `${filtered.length} of ${formatTrackCount(cacheEntries)} · ${cacheUsedMb} MB`
          : `${formatTrackCount(cacheEntries)} · ${cacheUsedMb} MB`;
      }

      if (!listEl || !emptyEl) return;
      listEl.replaceChildren();
      if (filtered.length === 0) {
        listEl.hidden = true;
        emptyEl.textContent =
          cachedItems.length === 0 ? "No cached tracks." : "No matching tracks.";
        emptyEl.hidden = false;
        syncSelectionUi();
        return;
      }
      listEl.hidden = false;
      emptyEl.hidden = true;

      const frag = document.createDocumentFragment();
      for (const item of filtered) {
        const encId = encodeURIComponent(item.id);
        const coverUrl = `/admin/cache/${encId}/cover`;
        const metaParts = [formatSize(item.file_size)];
        if (item.bitrate) metaParts.push(`${item.bitrate} Opus`);
        const srcLabel = formatSource(item.source);
        if (srcLabel) metaParts.push(srcLabel);
        if (item.normalized) metaParts.push("Normalized");

        frag.append(
          el(
            "div",
            { className: "cache-row", "data-track-id": item.id, role: "listitem" },
            el("input", {
              type: "checkbox",
              className: "cache-row-check",
              checked: selectedIds.has(item.id),
              "aria-label": `Select ${item.name}`,
            }),
            el(
              "a",
              {
                className: "cache-cover-link",
                href: coverUrl,
                target: "_blank",
                rel: "noopener",
                title: "Open full cover art",
                "aria-label": `Open cover art for ${item.name}`,
              },
              el("img", {
                className: "cache-cover-img",
                src: `${coverUrl}?s=${encodeURIComponent(String(item.file_size || 0))}`,
                alt: "",
                loading: "lazy",
                decoding: "async",
              }),
              el("span", { className: "cache-cover-fallback", textContent: "♪", "aria-hidden": "true" })
            ),
            el(
              "div",
              { className: "cache-row-info" },
              el("p", { className: "cache-row-name", textContent: item.name, title: item.name }),
              el("p", { className: "cache-row-meta", textContent: metaParts.join(" · ") })
            ),
            el(
              "div",
              { className: "cache-row-actions" },
              el("a", {
                className: "btn btn-sm",
                href: `/admin/cache/${encId}/file?inline=1`,
                target: "_blank",
                rel: "noopener",
                textContent: "Play",
              }),
              el("a", {
                className: "btn btn-sm",
                href: `/admin/cache/${encId}/file`,
                download: item.file_name || "",
                textContent: "Download",
              }),
              el("button", {
                type: "button",
                className: "btn btn-sm btn-danger cache-delete-btn",
                textContent: "Delete",
              })
            )
          )
        );
      }
      listEl.append(frag);
      syncSelectionUi();
    };

    if (listEl) {
      listEl.addEventListener("click", (e) => {
        const delBtn = e.target.closest(".cache-delete-btn");
        if (delBtn) {
          const id = delBtn.closest(".cache-row")?.dataset.trackId;
          if (id) deleteCacheIds([id], delBtn);
          return;
        }
        if (e.target.closest(".cache-cover-link, .cache-row-actions")) return;
        const row = e.target.closest(".cache-row");
        if (row) handleRowSelect(row.dataset.trackId, e.shiftKey);
      });
      listEl.addEventListener(
        "load",
        (e) => {
          if (e.target.classList?.contains("cache-cover-img")) {
            e.target.closest(".cache-cover-link")?.classList.add("is-loaded");
          }
        },
        true
      );
      listEl.addEventListener(
        "error",
        (e) => {
          if (e.target.classList?.contains("cache-cover-img")) {
            const link = e.target.closest(".cache-cover-link");
            if (link) {
              link.classList.add("is-missing");
              link.removeAttribute("href");
              link.removeAttribute("title");
            }
          }
        },
        true
      );
      const openCoverPreview = (e) => {
        const link = e.target.closest?.(".cache-cover-link.is-loaded");
        if (!link) return;
        const img = link.querySelector(".cache-cover-img");
        showPreview(link, img?.currentSrc || img?.src);
      };
      const closeCoverPreview = (e) => {
        const link = e.target.closest?.(".cache-cover-link.is-loaded");
        if (link && !link.contains(e.relatedTarget)) hidePreview();
      };
      listEl.addEventListener("mouseover", openCoverPreview);
      listEl.addEventListener("focusin", openCoverPreview);
      listEl.addEventListener("mouseout", closeCoverPreview);
      listEl.addEventListener("focusout", closeCoverPreview);
    }

    const loadCacheList = async () => {
      if (listEl) {
        listEl.replaceChildren();
        listEl.hidden = true;
      }
      if (emptyEl) {
        emptyEl.textContent = "Loading...";
        emptyEl.hidden = false;
      }
      if (summaryEl) summaryEl.textContent = "";
      try {
        const res = await fetch("/admin/cache/list");
        if (redirectIfLoggedOut(res)) return;
        if (!res.ok) throw new Error("load failed");
        const data = await res.json();
        cachedItems = Array.isArray(data.items) ? data.items : [];
        const liveIds = new Set(cachedItems.map((x) => x.id));
        for (const id of [...selectedIds]) {
          if (!liveIds.has(id)) selectedIds.delete(id);
        }
        cacheUsedMb = typeof data.used_mb === "string" ? data.used_mb : "0.0";
        cacheEntries = typeof data.entries === "number" ? data.entries : cachedItems.length;
        syncUsageText();
        syncFilterOptions();
        renderCacheList();
      } catch {
        if (emptyEl) {
          emptyEl.textContent = "Couldn't load cached tracks.";
          emptyEl.hidden = false;
        }
      }
    };

    if (selectAllBtn) {
      selectAllBtn.addEventListener("click", () => {
        if (visibleItems.length === 0) return;
        const allSelected = visibleItems.every((item) => selectedIds.has(item.id));
        for (const item of visibleItems) {
          if (allSelected) selectedIds.delete(item.id);
          else selectedIds.add(item.id);
        }
        anchorId = null;
        syncSelectionUi();
      });
    }

    if (bulkDownloadBtn) {
      bulkDownloadBtn.addEventListener("click", () => {
        const ids = cachedItems.filter((x) => selectedIds.has(x.id)).map((x) => x.id);
        if (ids.length === 0) return;
        if (ids.length === 1) {
          const item = cachedItems.find((x) => x.id === ids[0]);
          triggerDownload(`/admin/cache/${encodeURIComponent(ids[0])}/file`, item?.file_name || "");
          return;
        }
        if (bulkDownloadForm && bulkDownloadIdsInput) {
          bulkDownloadIdsInput.value = ids.join("\n");
          bulkDownloadForm.submit();
        }
      });
    }

    if (bulkDeleteBtn) {
      bulkDeleteBtn.addEventListener("click", () => {
        const ids = cachedItems.filter((x) => selectedIds.has(x.id)).map((x) => x.id);
        deleteCacheIds(ids);
      });
    }

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && selectedIds.size > 0 && !panelCache.hidden) {
        clearSelection();
      }
    });

    openCachePanel = () => {
      clearSelection();
      if (searchInput) searchInput.value = "";
      if (qualityFilter) qualityFilter.value = "";
      if (sourceFilter) sourceFilter.value = "";
      loadCacheList();
      if (searchInput) searchInput.focus();
    };

    window.addEventListener("scroll", hidePreview, { passive: true });
    searchInput?.addEventListener("input", renderCacheList);
    qualityFilter?.addEventListener("change", renderCacheList);
    sourceFilter?.addEventListener("change", renderCacheList);
  }

  $("disconnect-form")?.addEventListener("submit", (e) => {
    if (!confirm("Disconnect togewire from your Spotify account?")) e.preventDefault();
  });

  const manualDownloadForm = $("manual-download-form");
  const tabDashboard = $("tab-dashboard");
  const tabDownload = $("tab-download");
  const panelDashboard = $("panel-dashboard");
  const panelDownload = $("panel-download");
  const cacheBackBtn = $("cache-back-btn");
  let refreshCurrentJob = null;
  if (tabDashboard && tabDownload && panelDashboard && panelDownload) {
    const setActiveTab = (tab, updateHash = true) => {
      const target = tab === "cache" && panelCache ? "cache" : tab === "download" ? "download" : "dashboard";
      const isDashboard = target === "dashboard";
      const isDownload = target === "download";
      const isCache = target === "cache";
      if (!isCache) leaveCachePanel();
      tabDashboard.classList.toggle("is-active", isDashboard);
      tabDashboard.setAttribute("aria-selected", String(isDashboard));
      tabDownload.classList.toggle("is-active", isDownload);
      tabDownload.setAttribute("aria-selected", String(isDownload));
      panelDashboard.hidden = !isDashboard;
      panelDownload.hidden = !isDownload;
      if (panelCache) panelCache.hidden = !isCache;
      if (updateHash) {
        const nextHash = isDownload ? "#download" : isCache ? "#cache" : "";
        if (window.location.hash !== nextHash) {
          window.history.replaceState({}, document.title, window.location.pathname + nextHash);
        }
      }
      if (isDownload) {
        refreshCurrentJob?.();
        $("manual-download-url")?.focus();
      } else if (isCache && openCachePanel) {
        openCachePanel();
      }
    };
    tabDashboard.addEventListener("click", () => setActiveTab("dashboard"));
    tabDownload.addEventListener("click", () => setActiveTab("download"));
    if (viewCacheBtn && panelCache) viewCacheBtn.addEventListener("click", () => setActiveTab("cache"));
    cacheBackBtn?.addEventListener("click", () => setActiveTab("dashboard"));
    if (window.location.hash === "#download") setActiveTab("download", false);
    else if (window.location.hash === "#cache" && panelCache) setActiveTab("cache", false);
  }
  if (manualDownloadForm) {
    const urlInput = $("manual-download-url");
    const sourceGroup = $("manual-download-source-group");
    const qualityGroup = $("manual-download-quality-group");
    const qualitySelect = $("manual-download-quality");
    const normalizeInput = $("manual-download-normalize");
    const downloadBtn = $("manual-download-btn");
    const errorEl = $("manual-download-error");
    const listEl = $("manual-download-list");

    const isYoutubeUrl = (val) =>
      /(?:^|\/\/)(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\//i.test(val.trim());
    const syncManualDownloadOptions = () => {
      const ytLink = urlInput ? isYoutubeUrl(urlInput.value) : false;
      if (sourceGroup) sourceGroup.hidden = ytLink;
      if (qualityGroup) {
        const checkedSource = manualDownloadForm.querySelector('input[name="source"]:checked');
        qualityGroup.hidden = ytLink || !checkedSource || checkedSource.value === "ytdlp";
      }
    };
    urlInput?.addEventListener("input", syncManualDownloadOptions);
    manualDownloadForm.addEventListener("change", syncManualDownloadOptions);
    syncManualDownloadOptions();

    const startedJobIds = new Set();
    const autoSavedJobIds = new Set();
    let currentJobs = [];
    let lastRenderedJson = "";
    let pollTimer = null;
    let submitting = false;

    const stopPolling = () => {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const schedulePoll = (delayMs) => {
      stopPolling();
      pollTimer = setTimeout(() => {
        pollTimer = null;
        pollQueue();
      }, delayMs);
    };

    const setHeaderLabel = (suffix) => {
      if (tabDownload) tabDownload.textContent = suffix ? `Direct download (${suffix})` : "Direct download";
    };

    const setFormError = (msg) => {
      if (!errorEl) return;
      errorEl.textContent = msg || "";
      errorEl.hidden = !msg;
    };

    const hasPendingWork = (jobs) =>
      jobs.some((j) => j.status === "running" || j.status === "paused" || j.status === "queued");

    const syncSubmitButton = () => {
      if (!downloadBtn) return;
      downloadBtn.disabled = submitting;
      downloadBtn.textContent = submitting
        ? "Adding..."
        : hasPendingWork(currentJobs)
          ? "Add to queue"
          : "Start download";
    };

    const updateTabBadge = (jobs) => {
      const active = jobs.find((j) => j.status === "running" || j.status === "paused");
      const queuedCount = jobs.filter((j) => j.status === "queued").length;
      const readyCount = jobs.filter((j) => j.status === "ready").length;
      const errorCount = jobs.filter((j) => j.status === "error").length;

      if (active) {
        const base =
          active.status === "paused"
            ? "Paused"
            : active.total > 1
              ? `${Math.min(active.done + 1, active.total)}/${active.total}`
              : "1/1";
        setHeaderLabel(queuedCount > 0 ? `${base}, +${queuedCount}` : base);
      } else if (queuedCount > 0) {
        setHeaderLabel(`${queuedCount} queued`);
      } else if (readyCount > 0) {
        setHeaderLabel(readyCount === 1 ? "Ready" : `${readyCount} ready`);
      } else if (errorCount > 0) {
        setHeaderLabel("Failed");
      } else {
        setHeaderLabel("");
      }
    };

    const applyJobsOrPoll = (data) => {
      if (data && Array.isArray(data.jobs)) applyJobs(data.jobs);
      else pollQueue();
    };

    const postJobAction = async (jobId, action) => {
      try {
        const res = await fetch(
          `/admin/download/${encodeURIComponent(jobId)}/${action}`,
          { method: "POST" }
        );
        if (redirectIfLoggedOut(res)) return;
        if (res.ok) applyJobsOrPoll(await res.json().catch(() => null));
      } catch {
        /* ignore */
      }
    };

    const renderJobItem = (job, queuePos) => {
      const isActive = job.status === "running" || job.status === "paused";
      let statusText = "";
      if (job.status === "queued") {
        statusText = queuePos > 0 ? `Queued (#${queuePos})` : "Queued";
      } else if (isActive) {
        const verb = job.stopping ? "Finishing" : job.status === "paused" ? "Paused" : "Downloading";
        statusText =
          job.total > 1
            ? `${verb} (${Math.min(job.done + 1, job.total)}/${job.total}): ${job.current || "..."}`
            : job.current
              ? `${verb}: ${job.current}`
              : "Resolving link...";
      } else if (job.status === "ready") {
        const skipNote = job.skipped > 0 ? ` (${job.skipped} skipped)` : "";
        statusText = `Ready: ${job.filename || "download"}${skipNote}`;
      } else if (job.status === "error") {
        statusText = job.error || "Download failed";
      }

      const actionBtn = (textContent, cls, onclick) =>
        el("button", { type: "button", className: `btn btn-sm ${cls}`.trim(), textContent, onclick });
      const confirmCancel = (msg) => () => {
        if (confirm(msg)) postJobAction(job.id, "cancel");
      };

      const actionEls = [];
      if (job.status === "queued") {
        actionEls.push(actionBtn("Remove", "btn-danger", () => postJobAction(job.id, "cancel")));
      } else if (isActive) {
        const paused = job.status === "paused";
        const stopping = !!job.stopping;
        if ((job.total > 1 || paused) && !stopping) {
          actionEls.push(
            actionBtn(paused ? "Resume" : "Pause", "", () =>
              postJobAction(job.id, paused ? "resume" : "pause")
            )
          );
        }
        if (job.total > 1) {
          actionEls.push(
            el("button", {
              type: "button",
              className: "btn btn-sm",
              disabled: stopping,
              textContent: stopping ? "Stopping..." : "Stop",
              onclick: () => postJobAction(job.id, "stop"),
            })
          );
        }
        actionEls.push(
          actionBtn(
            "Cancel",
            "btn-danger",
            confirmCancel("Cancel this download and delete its temporary files from the server?")
          )
        );
      } else if (job.status === "ready") {
        actionEls.push(
          el("a", {
            className: "btn btn-sm",
            href: `/admin/download/${encodeURIComponent(job.id)}/file`,
            download: "",
            textContent: "Save to device",
          }),
          actionBtn(
            "Dismiss",
            "btn-danger",
            confirmCancel("Dismiss this download and delete its temporary files from the server?")
          )
        );
      } else if (job.status === "error") {
        actionEls.push(actionBtn("Dismiss", "btn-danger", () => postJobAction(job.id, "cancel")));
      }

      const showInput =
        !job.title &&
        job.input &&
        (job.status === "queued" || job.status === "error" || (isActive && !job.current));

      return el(
        "div",
        { className: "manual-download-item" },
        job.title && el("p", { className: "manual-download-title", textContent: job.title }),
        showInput && el("p", { className: "manual-download-input", textContent: job.input, title: job.input }),
        job.details && el("p", { className: "manual-download-meta", textContent: job.details }),
        el("p", {
          className: job.status === "error" ? "hint manual-download-status-error" : "hint",
          textContent: statusText,
        }),
        actionEls.length > 0 && el("div", { className: "actions" }, ...actionEls)
      );
    };

    const applyJobs = (jobs) => {
      currentJobs = Array.isArray(jobs) ? jobs : [];
      syncSubmitButton();
      updateTabBadge(currentJobs);

      if (listEl) {
        const nextJson = JSON.stringify(currentJobs);
        if (nextJson !== lastRenderedJson) {
          lastRenderedJson = nextJson;
          let queuedIdx = 0;
          listEl.replaceChildren(
            ...currentJobs.map((job) => {
              if (job.status === "queued") queuedIdx += 1;
              return renderJobItem(job, job.status === "queued" ? queuedIdx : 0);
            })
          );
          listEl.hidden = currentJobs.length === 0;
        }
        for (const job of currentJobs) {
          if (job.status === "ready" && startedJobIds.has(job.id) && !autoSavedJobIds.has(job.id)) {
            autoSavedJobIds.add(job.id);
            triggerDownload(`/admin/download/${encodeURIComponent(job.id)}/file`);
          }
        }
      }

      if (hasPendingWork(currentJobs)) schedulePoll(1000);
      else stopPolling();
    };

    const pollQueue = async () => {
      try {
        const res = await fetch("/admin/download");
        if (redirectIfLoggedOut(res) || !res.ok) return;
        const data = await res.json().catch(() => null);
        if (data && Array.isArray(data.jobs)) applyJobs(data.jobs);
      } catch {
        if (hasPendingWork(currentJobs)) schedulePoll(1500);
      }
    };

    // Reattach to queued, active, ready, or failed downloads on load or when opening the tab.
    refreshCurrentJob = pollQueue;
    pollQueue();

    manualDownloadForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!manualDownloadForm.reportValidity()) return;

      const url = urlInput ? urlInput.value.trim() : "";
      const quality = qualitySelect ? qualitySelect.value : "max";
      const sourceInput = manualDownloadForm.querySelector('input[name="source"]:checked');
      const source =
        sourceGroup && !sourceGroup.hidden && sourceInput ? sourceInput.value : undefined;
      const normalize = normalizeInput ? normalizeInput.checked : false;

      submitting = true;
      setFormError("");
      syncSubmitButton();

      try {
        const res = await fetch("/admin/download", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url, quality, source, normalize }),
        });
        if (redirectIfLoggedOut(res)) return;
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.id) throw new Error(data.error || "Could not start download");
        startedJobIds.add(data.id);
        if (urlInput) {
          urlInput.value = "";
          syncManualDownloadOptions();
          urlInput.focus();
        }
        applyJobsOrPoll(data);
      } catch (err) {
        setFormError(err.message || "Could not start download");
      } finally {
        submitting = false;
        syncSubmitButton();
      }
    });
  }

  const startPairBtn = $("start-pair-btn");
  if (startPairBtn) {
    startPairBtn.addEventListener("click", async () => {
      startPairBtn.disabled = true;
      startPairBtn.textContent = "Opening Spotify...";

      // Open new tab early in user gesture context to avoid popup blocker
      const pairWindow = window.open("about:blank", "_blank");
      if (pairWindow) pairWindow.opener = null;

      try {
        const res = await fetch("/admin/pair/start", { method: "POST" });
        if (redirectIfLoggedOut(res)) {
          if (pairWindow) pairWindow.close();
          return;
        }
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || "Failed to start pairing");
        }
        const data = await res.json();
        const linkUrl = data.verification_uri_complete ||
          `${data.verification_uri || "https://spotify.com/pair"}?code=${encodeURIComponent(data.user_code)}`;
        if (typeof linkUrl !== "string" || !linkUrl.startsWith("https://")) {
          throw new Error("Invalid verification URL from Spotify");
        }

        if (pairWindow) {
          pairWindow.location.href = linkUrl;
        } else {
          window.open(linkUrl, "_blank");
        }

        startPairBtn.textContent = "Waiting for Spotify...";

        let intervalMs = Math.max(data.interval || 5, 3) * 1000;
        let pollFailures = 0;
        const deviceCode = data.device_code;

        async function poll() {
          try {
            const pollRes = await fetch("/admin/pair/poll", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ device_code: deviceCode }),
            });
            if (redirectIfLoggedOut(pollRes)) return;
            if (!pollRes.ok) throw new Error("Poll request failed");
            pollFailures = 0;
            const pollData = await pollRes.json();
            if (pollData.status === "paired") {
              window.location.href = "/admin?n=paired";
              return;
            }
            if (pollData.status === "error") {
              alert("Pairing error: " + (pollData.message || "Unknown error"));
              startPairBtn.disabled = false;
              startPairBtn.textContent = "Pair Spotify";
              return;
            }
            // RFC 8628: slow_down means add 5s to the interval from now on.
            if (pollData.status === "slow_down") intervalMs += 5000;
            setTimeout(poll, intervalMs);
          } catch {
            pollFailures += 1;
            if (pollFailures >= 5) {
              alert("Lost connection to togewire while waiting for Spotify pairing.");
              startPairBtn.disabled = false;
              startPairBtn.textContent = "Pair Spotify";
              return;
            }
            setTimeout(poll, intervalMs);
          }
        }

        setTimeout(poll, intervalMs);
      } catch (e) {
        if (pairWindow) pairWindow.close();
        alert("Could not start pairing: " + e.message);
        startPairBtn.disabled = false;
        startPairBtn.textContent = "Pair Spotify";
      }
    });
  }

  const toggle = document.getElementById("player-toggle");
  const playerNav = document.getElementById("player-nav");
  const switchLabel = document.getElementById("player-toggle-label");
  if (!toggle || !playerNav || toggle.disabled) return;

  let liveWs = null;
  let liveReconnectTimer = null;
  let liveReconnectDelay = 1000;

  function disconnectLiveWs() {
    if (liveReconnectTimer) {
      clearTimeout(liveReconnectTimer);
      liveReconnectTimer = null;
    }
    if (liveWs) {
      liveWs.onclose = null;
      liveWs.onmessage = null;
      liveWs.close();
      liveWs = null;
    }
    playerNav.classList.remove("is-live");
  }

  function connectLiveWs() {
    if (!toggle.checked || liveWs) return;
    if (liveReconnectTimer) {
      clearTimeout(liveReconnectTimer);
      liveReconnectTimer = null;
    }
    try {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}/ws`);
      liveWs = ws;
      ws.onopen = () => {
        liveReconnectDelay = 1000;
      };
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === "track_update") {
            playerNav.classList.toggle("is-live", !!(msg.data && msg.data.isPlaying));
          }
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (liveWs === ws) liveWs = null;
        playerNav.classList.remove("is-live");
        if (!toggle.checked) return;
        liveReconnectTimer = setTimeout(() => {
          liveReconnectTimer = null;
          liveReconnectDelay = Math.min(liveReconnectDelay * 2, 5000);
          connectLiveWs();
        }, liveReconnectDelay);
      };
    } catch {
      /* ignore */
    }
  }

  const lowDataGroup = document.getElementById("low-data-group");
  function setPlayerUi(enabled) {
    toggle.checked = enabled;
    playerNav.classList.toggle("is-on", enabled);
    if (!enabled) disconnectLiveWs();
    if (enabled) playerNav.removeAttribute("title");
    else playerNav.setAttribute("title", "Turn the player on first");
    if (switchLabel) switchLabel.textContent = enabled ? "On" : "Off";
    if (lowDataGroup) lowDataGroup.hidden = !enabled;
  }

  setPlayerUi(toggle.checked);
  if (toggle.checked) connectLiveWs();
  window.addEventListener("pagehide", disconnectLiveWs);

  let busy = false;
  toggle.addEventListener("change", async () => {
    if (busy) return;
    busy = true;
    const enabled = toggle.checked;
    setPlayerUi(enabled);
    try {
      const res = await fetch("/admin/player", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (redirectIfLoggedOut(res)) return;
      if (!res.ok) throw new Error("save failed");
      const data = await res.json();
      setPlayerUi(!!data.enabled);
      if (data.enabled) connectLiveWs();
    } catch {
      setPlayerUi(!enabled);
      if (!enabled) connectLiveWs();
      alert("Couldn't turn the player " + (enabled ? "on" : "off"));
    } finally {
      busy = false;
    }
  });
})();
