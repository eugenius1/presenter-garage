/**
 * The script of `report.html` (`report.ts`), as plain JavaScript: it is written into the page as it
 * stands, never bundled or compiled. Kept free of backticks and `${` for
 * that reason.
 */
export const CLIENT = String.raw`
(function () {
  "use strict";
  var data = JSON.parse(document.getElementById("data").textContent);
  var L = data.labels;
  var BUCKETS = {
    identical: "identical", spacing: "spacing or end punctuation only", groups: "group names only",
    different: "real differences", renamed: "renamed", onlyA: "only in " + L.a, onlyB: "only in " + L.b
  };
  var LATER = { a: L.a + " edited later", b: L.b + " edited later", same: "same time", unknown: "no dates" };
  var SOURCES = data.dateSources;
  // The same two workspaces share one key, so a report written again keeps the picks made in the last one;
  // a pick's id names both files, and one for a song no longer there is simply not shown.
  var KEY = "presenter-garage-decisions:" + L.a + "=" + data.sources.a.root + ":" + L.b + "=" + data.sources.b.root;
  // By pair id: each item's pick, by item id, and for a pair with no items (a song only one side has), the song's.
  var decisions = {};
  try { decisions = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { decisions = {}; }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(decisions)); } catch (e) { /* private window: kept for this visit only */ } }
  var byId = {};
  data.pairs.forEach(function (p) { byId[p.id] = p; });
  function itemsOf(p) { return (p.differences || []).reduce(function (all, d) { return all.concat(d.items); }, []); }
  // A whole song's pick fills every item; one kept by an earlier version of this page was only that.
  function filled(p, pick) {
    var state = { song: pick, items: {}, fingerprint: p.fingerprint };
    itemsOf(p).forEach(function (it) { state.items[it.id] = pick; });
    return state;
  }
  // An item is numbered within its song's words, so picks kept for a song that reads otherwise now were made on other items.
  Object.keys(decisions).forEach(function (id) {
    var p = byId[id];
    if (!p) return;
    if (typeof decisions[id] === "string") decisions[id] = filled(p, decisions[id]);
    else if (decisions[id].fingerprint && decisions[id].fingerprint !== p.fingerprint) delete decisions[id];
  });
  // Which songs are folded to their heading: every one, bar those opened since, once all are folded. A view, not a pick: never saved.
  var foldedAll = false;
  var folded = {};
  function isFolded(p) { return Object.prototype.hasOwnProperty.call(folded, p.id) ? folded[p.id] : foldedAll; }
  function stateOf(p) { return decisions[p.id] || (decisions[p.id] = { items: {}, fingerprint: p.fingerprint }); }
  function isDecided(p) {
    var state = decisions[p.id];
    if (!state) return false;
    var items = itemsOf(p);
    if (!items.length) return !!state.song;
    return items.every(function (it) { return state.items[it.id]; });
  }
  // The song's pick as the file records it: one side, skip, or mixed where its items were taken from both.
  function songPick(p) {
    var state = decisions[p.id];
    if (!state) return null;
    var items = itemsOf(p);
    if (!items.length) return state.song || null;
    var picks = {};
    items.forEach(function (it) { if (state.items[it.id]) picks[state.items[it.id]] = true; });
    var keys = Object.keys(picks);
    return keys.length > 1 ? "mixed" : keys.length ? keys[0] : null;
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (k === "text") node.textContent = attrs[k]; else node.setAttribute(k, attrs[k]); }
    (children || []).forEach(function (c) { if (c != null) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return node;
  }
  function $(id) { return document.getElementById(id); }

  // A non-breaking space looks like any other; drawn so that it does not.
  function textWithSpaces(text) {
    var frag = document.createDocumentFragment();
    text.split(/( | | )/).forEach(function (part) {
      if (!part) return;
      if (/^[   ]$/.test(part)) frag.appendChild(el("span", { "class": "nbsp", title: "non-breaking space", text: part }));
      else frag.appendChild(document.createTextNode(part));
    });
    return frag;
  }
  function run(r) {
    if (Array.isArray(r) && r[0] === "\n") return el("mark", { "class": "break", title: "the other side does not break the line here", text: "↵" });
    if (Array.isArray(r)) { var m = el("mark"); m.appendChild(textWithSpaces(r[0])); return m; }
    var s = el("span"); s.appendChild(textWithSpaces(r)); return s;
  }
  function groupView(g) {
    if (!g) return el("div", { "class": "none", text: "no such group" });
    var name = el("div", { "class": "group" }, ["[", run(g.name), "]"]);
    var slides = g.slides.map(function (s) {
      var macros = s.macros.length ? el("div", null, s.macros.map(function (m) {
        var chip = el("span", { "class": "macro" }); chip.appendChild(run(m)); return chip;
      })) : null;
      var lines = s.lines.map(function (line) { return el("div", { "class": "line" }, line.map(run)); });
      if (!s.lines.length) lines = [el("div", { "class": "none", text: "no text" })];
      var slide = el("div", { "class": s.split ? "slide split" : "slide" }, [macros].concat(lines));
      if (s.split) slide.title = "the other side carries on into this slide's words: they are split across slides differently";
      return slide;
    });
    return el("div", null, [name].concat(slides));
  }

  // Filters.
  function fillSelect(select, options) {
    options.forEach(function (o) { select.appendChild(el("option", { value: o[0], text: o[1] })); });
  }
  var counts = data.summary.buckets;
  fillSelect($("f-bucket"), [["open", "needs a decision (all but identical)"], ["", "all"]].concat(
    Object.keys(BUCKETS).map(function (k) { return [k, BUCKETS[k] + " (" + counts[k] + ")"]; })));
  fillSelect($("f-later"), [["", "any"]].concat(Object.keys(LATER).map(function (k) { return [k, LATER[k]]; })));
  $("created").textContent = "compared " + data.created.slice(0, 16).replace("T", " ");
  $("base").textContent = "· a plan from these decisions writes into " + L[data.base];
  var OTHER = data.base === "a" ? "b" : "a";
  $("f-offers-yes").textContent = L[OTHER] + " has something the ranking prefers (" + data.summary.offers + ")";
  if (data.offersOnly) $("f-offers").value = "yes";

  // Words only, or every difference: a view, never a pick, so nothing of it is saved.
  var view = data.view === "all" ? "all" : "words";
  // The group to bring into sight once the full view is drawn, when a change in the words view led there.
  var scrollTo = null;
  function setView(next, row) {
    view = next;
    scrollTo = row === undefined ? null : row;
    $("v-words").className = view === "words" ? "chosen" : "";
    $("v-all").className = view === "all" ? "chosen" : "";
    $("v-words").setAttribute("aria-pressed", String(view === "words"));
    $("v-all").setAttribute("aria-pressed", String(view === "all"));
    Array.prototype.forEach.call(document.querySelectorAll(".words-only"), function (n) { n.hidden = view !== "words"; });
    // The words view only reads: picks are made in the full view, item by item.
    $("accept-shown").hidden = view !== "all";
    applyFilters(shown[at] && shown[at].id);
  }
  $("v-words").addEventListener("click", function () { setView("words"); });
  $("v-all").addEventListener("click", function () { setView("all"); });
  ["f-size", "f-case"].forEach(function (id) { $(id).addEventListener("change", function () { applyFilters(shown[at] && shown[at].id); }); });
  // A group's changes as the words view shows them: case set aside if asked, then by size.
  function changesIn(g) {
    var size = $("f-size").value;
    var changes = $("f-case").checked ? (g.ignoringCase || g.changes.filter(function (c) { return !c.caseOnly; })) : g.changes;
    return changes.filter(function (c) { return !size || c.size === size; });
  }
  function wordGroups(p) {
    return p.words.map(function (g) { return { g: g, changes: changesIn(g) }; }).filter(function (x) { return x.changes.length; });
  }
  function hasSmall(p) { return wordGroups(p).some(function (x) { return x.changes.some(function (c) { return c.size === "small"; }); }); }

  var shown = [];
  var at = 0;
  function nameOf(p) { return (p.a || p.b).name; }
  function applyFilters(keepId) {
    var bucket = $("f-bucket").value, later = $("f-later").value, decided = $("f-decided").value, offers = $("f-offers").value;
    var q = $("f-name").value.trim().toLowerCase();
    shown = data.pairs.filter(function (p) {
      if (bucket === "open" ? p.bucket === "identical" : bucket && p.bucket !== bucket) return false;
      if (later && p.later !== later) return false;
      if (offers && !p.offers) return false;
      if (decided === "yes" && !isDecided(p)) return false;
      if (decided === "no" && isDecided(p)) return false;
      if (q && nameOf(p).toLowerCase().indexOf(q) < 0 && (!p.b || p.b.name.toLowerCase().indexOf(q) < 0)) return false;
      if (view === "words" && !wordGroups(p).length) return false;
      return true;
    });
    // Songs with a word or two to read one by one first, each kind in the order the comparison found them.
    if (view === "words") shown = shown.filter(hasSmall).concat(shown.filter(function (p) { return !hasSmall(p); }));
    var jump = $("jump");
    jump.textContent = "";
    shown.forEach(function (p, i) {
      jump.appendChild(el("option", { value: String(i), text: (isDecided(p) ? "✓ " : "") + nameOf(p) }));
    });
    var found = keepId ? shown.findIndex(function (p) { return p.id === keepId; }) : -1;
    at = found >= 0 ? found : Math.min(at, Math.max(shown.length - 1, 0));
    draw();
  }
  ["f-bucket", "f-later", "f-decided", "f-offers"].forEach(function (id) { $(id).addEventListener("change", function () { at = 0; applyFilters(); }); });
  $("f-name").addEventListener("input", function () { at = 0; applyFilters(); });

  function progress() {
    var open = data.pairs.filter(function (p) { return p.bucket !== "identical"; });
    var done = open.filter(isDecided).length;
    $("progress").textContent = done + " of " + open.length + " decided";
  }

  function sideMeta(p, side) {
    var song = p[side], label = L[side];
    if (!song) return el("div", null, [el("div", { "class": "side", text: label }), el("div", { "class": "none", text: "not in " + label })]);
    var e = song.edited;
    var date = e.at ? e.at.slice(0, 16).replace("T", " ") : (e.notAfter ? "not since " + e.notAfter.slice(0, 10) : "unknown");
    var byRule = Object.create(null);
    song.findings.forEach(function (f) { if (f.excepted === undefined) byRule[f.rule] = (byRule[f.rule] || 0) + 1; });
    var rules = Object.keys(byRule).map(function (k) { return k + " " + byRule[k]; }).join(", ");
    return el("div", null, [
      el("div", { "class": "side" }, [label, p.later === side ? el("span", { "class": "later", text: " · edited later" }) : null]),
      el("div", { text: song.file }),
      // Only an edit in a database's history is called one: a .pro file's date moved whenever the song was shown.
      el("div", { "class": "muted", text: (e.source === "history" || e.source === "none" ? "Edited " : "Dated ") + date + " (" + SOURCES[e.source] + (e.peer ? ", computer " + e.peer : "") + ")" }),
      el("div", { "class": "muted", text: "Rule breaks by tier: " + song.breaks.join(" · ") + (rules ? " (" + rules + ")" : "") }),
      song.id ? el("div", { "class": "muted", text: "ID " + song.id }) : null,
      // The same song saved again in this workspace, as the duplicate finder groups them.
      p.copies && p.copies[side] ? el("div", { "class": "copies", text: label + " also has this song as " + p.copies[side].map(function (c) {
        return c.file + " (" + Math.round(c.similarity * 100) + "% alike)";
      }).join(", ") }) : null
    ]);
  }

  function choice(p, pick, text) {
    var b = el("button", { type: "button", text: text });
    if (isDecided(p) && songPick(p) === pick) b.className = "chosen";
    b.addEventListener("click", function () { decide(p, pick); });
    return b;
  }

  // One button per side and skip, for a set of items: chosen when every one of them has that pick.
  function itemChoices(p, items, proposed) {
    var state = decisions[p.id];
    return ["a", "b", "skip"].map(function (pick) {
      var b = el("button", { type: "button", text: pick === "skip" ? "skip" : L[pick] });
      var all = state && items.every(function (it) { return state.items[it.id] === pick; });
      b.className = (all ? "chosen" : "") + (pick === proposed ? " proposed" : "");
      if (pick === proposed) b.title = "proposed";
      b.addEventListener("click", function () {
        var st = stateOf(p);
        items.forEach(function (it) { st.items[it.id] = pick; });
        save();
        applyFilters(p.id);
      });
      return b;
    });
  }

  function decide(p, pick) {
    if (pick) decisions[p.id] = filled(p, pick); else delete decisions[p.id];
    save();
    // Filtered again, since a decision can take the song out of what is
    // shown; then on to the next song, or the one in its place.
    var next = pick ? shown[at + 1] : p;
    applyFilters(next && next.id);
  }

  function draw() {
    progress();
    var root = $("song");
    root.textContent = "";
    $("position").textContent = shown.length ? (at + 1) + " of " + shown.length + " shown" : "";
    $("jump").value = String(at);
    if (!shown.length) {
      root.appendChild(el("div", { "class": "empty", text: view === "words" ? "No song's words differ under these filters." : "No song matches these filters." }));
      return;
    }
    var p = shown[at];
    if (view === "words") return drawWords(root, p);
    var renamed = p.bucket === "renamed" ? " → " + p.b.name : "";
    var closed = isFolded(p);
    var toggle = el("button", { type: "button", "class": "song-toggle", "aria-expanded": String(!closed), "aria-controls": "song-body" }, [
      el("span", { "class": "caret", "aria-hidden": "true", text: closed ? "▸" : "▾" }), nameOf(p) + renamed
    ]);
    // Drawn again, so the focus goes to the new toggle, where the keyboard left it.
    toggle.addEventListener("click", function () { folded[p.id] = !closed; draw(); var again = document.querySelector("#song h2 button"); if (again) again.focus(); });
    var count = (p.differences || []).length;
    root.appendChild(el("h2", null, [toggle, el("span", { "class": "muted", text: count + (count === 1 ? " difference" : " differences") + (isDecided(p) ? ", decided" : "") })]));
    var body = el("div", { id: "song-body" });
    if (closed) body.hidden = true;
    root.appendChild(body);
    root = body;
    root.appendChild(el("div", null, [
      el("span", { "class": "badge", text: BUCKETS[p.bucket] }),
      p.content && p.bucket === "renamed" ? el("span", { "class": "badge", text: "words: " + BUCKETS[p.content] }) : null,
      p.matchedBy === "words"
        ? el("span", { "class": "badge words", text: "matched by words, " + Math.round(p.similarity * 100) + "% alike: check they are one song" })
        : p.matchedBy ? el("span", { "class": "badge", text: "matched by " + (p.matchedBy === "id" ? "ID" : "name") }) : null
    ]));
    root.appendChild(el("div", { "class": "meta" }, [sideMeta(p, "a"), sideMeta(p, "b")]));
    if (p.proposed) {
      var keep = p.proposed.pick === "a" ? L.a : L.b;
      root.appendChild(el("div", { "class": "proposal" }, [el("strong", { text: "Proposed: keep " + keep + ". " }), p.proposed.reason]));
    }
    if (p.bucket !== "identical") {
      var buttons = [];
      if (p.a) buttons.push(choice(p, "a", "Keep " + L.a + " (A)"));
      if (p.b) buttons.push(choice(p, "b", "Keep " + L.b + " (B)"));
      buttons.push(choice(p, "skip", "Skip (S)"));
      if (decisions[p.id]) { var clear = el("button", { type: "button", text: "Undecide" }); clear.addEventListener("click", function () { decide(p, null); }); buttons.push(clear); }
      root.appendChild(el("div", { "class": "decide" }, buttons));
    }
    var table = el("table", { "class": "sbs" }, [el("thead", null, [el("tr", null, [el("th", { text: L.a }), el("th", { text: L.b })])])]);
    var rows = el("tbody");
    var differences = {};
    (p.differences || []).forEach(function (d) { differences[d.row] = d; });
    p.rows.forEach(function (r, row) {
      var d = differences[row];
      if (d) {
        var other = data.base === "a" ? "b" : "a";
        var items = el("div", { "class": "items" }, d.items.map(function (it) {
          return el("div", { "class": "item" }, [el("span", { "class": "what", text: it.label })].concat(itemChoices(p, [it], d.pick),
            it.cannot ? [el("span", { "class": "cannot", text: "taking " + L[other] + " here cannot be written: " + it.cannot })] : []));
        }));
        rows.appendChild(el("tr", { "class": "difference" }, [el("td", { colspan: "2" }, [
          el("strong", { text: (d.decide ? "Kept from " : "Take ") + L[d.pick] + " here. " }), d.reason,
          el("span", { "class": "badge decided", text: "decided by " + d.decided }),
          d.items.length > 1 ? el("span", { "class": "choices", title: "every choice in this group" }, itemChoices(p, d.items, d.pick)) : null,
          items
        ])]));
      }
      rows.appendChild(el("tr", { id: "row-" + row }, [
        el("td", null, [p.a ? groupView(r.a) : el("div", { "class": "none", text: "—" })]),
        el("td", null, [p.b ? groupView(r.b) : el("div", { "class": "none", text: "—" })])
      ]));
    });
    table.appendChild(rows);
    root.appendChild(table);
    var target = scrollTo === null ? null : $("row-" + scrollTo);
    scrollTo = null;
    if (target) target.scrollIntoView({ block: "center" });
  }

  // The words view: each group whose words differ, each change with the words around it, leading to its place in the full view.
  function drawWords(root, p) {
    var groups = wordGroups(p);
    var all = groups.reduce(function (n, x) { return n.concat(x.changes); }, []);
    var small = all.filter(function (c) { return c.size === "small"; }).length;
    root.appendChild(el("h2", null, [nameOf(p) + (p.bucket === "renamed" ? " → " + p.b.name : ""), el("span", { "class": "muted", text:
      small + " small, " + (all.length - small) + " large" })]));
    root.appendChild(el("div", { "class": "muted view-note", text: "The words alone: line and slide breaks, spacing, .,;: at the end of a word and the team's line markers are not compared" +
      ($("f-case").checked ? ", nor case. " : ". ") + "Removed words are " + L.a + "'s, added words " + L.b + "'s, the words around them " + L[data.base] + "'s. " +
      "Choose in All differences; songs only one side has are there too." }));
    groups.forEach(function (x) {
      var g = x.g, name = g.group.a !== undefined && g.group.b !== undefined && g.group.a !== g.group.b ? g.group.a + " → " + g.group.b : (g.group.a !== undefined ? g.group.a : g.group.b);
      root.appendChild(el("div", { "class": "word-group", text: name + (g.group.a === undefined ? " (only in " + L.b + ")" : g.group.b === undefined ? " (only in " + L.a + ")" : "") }));
      x.changes.forEach(function (c) {
        var link = el("a", { href: "#row-" + g.row, text: "in All differences →" });
        // Opened first: a folded song would hide the group the link leads to.
        link.addEventListener("click", function (e) { e.preventDefault(); folded[p.id] = false; setView("all", g.row); });
        root.appendChild(el("div", { "class": "word-change" }, [
          c.before.length ? "… " + c.before.join(" ") + " " : "",
          c.removed.length ? el("del", { title: "only " + L.a + " has", text: c.removed.join(" ") }) : null,
          c.added.length ? el("ins", { title: "only " + L.b + " has", text: c.added.join(" ") }) : null,
          c.after.length ? " " + c.after.join(" ") + " …" : "",
          " ", el("span", { "class": c.size === "large" ? "badge large" : "badge", text: c.size }),
          c.caseOnly ? el("span", { "class": "badge", text: "case only" }) : null,
          link
        ]));
      });
    });
  }

  $("prev").addEventListener("click", function () { if (at > 0) { at--; draw(); } });
  $("next").addEventListener("click", function () { if (at < shown.length - 1) { at++; draw(); } });
  $("jump").addEventListener("change", function () { at = Number($("jump").value); draw(); });
  document.addEventListener("keydown", function (e) {
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var p = shown[at];
    if (e.key === "ArrowLeft" || e.key === "k") { if (at > 0) { at--; draw(); } }
    else if (e.key === "ArrowRight" || e.key === "j") { if (at < shown.length - 1) { at++; draw(); } }
    // A folded song is decided only once it is open, and only in the full view: its differences are what a pick is made by.
    else if (view === "all" && p && p.bucket !== "identical" && !isFolded(p) && (e.key === "a" && p.a || e.key === "b" && p.b || e.key === "s")) decide(p, e.key === "s" ? "skip" : e.key);
  });

  $("accept-shown").addEventListener("click", function () {
    // A song with a group only one side has is a person's to decide, one song at a time.
    var open = shown.filter(function (p) { return p.proposed && p.bucket !== "identical" && !isDecided(p); });
    if (!open.length || !confirm("Accept the proposed pick for every undecided choice in the " + open.length + " songs shown? A group only one side has is left for you.")) return;
    open.forEach(function (p) {
      var items = itemsOf(p);
      if (!items.length) { if (!p.proposed.decide) decisions[p.id] = { song: p.proposed.pick, items: {}, fingerprint: p.fingerprint }; return; }
      var state = stateOf(p);
      p.differences.forEach(function (d) {
        if (d.decide) return;
        d.items.forEach(function (it) { if (!state.items[it.id]) state.items[it.id] = d.pick; });
      });
    });
    save();
    applyFilters(shown[at] && shown[at].id);
  });

  $("collapse-all").addEventListener("click", function () { foldedAll = true; folded = {}; draw(); });
  $("expand-all").addEventListener("click", function () { foldedAll = false; folded = {}; draw(); });

  $("download").addEventListener("click", function () {
    var list = data.pairs.filter(function (p) { return songPick(p); }).map(function (p) {
      var pick = songPick(p);
      return {
        id: p.id, name: nameOf(p), bucket: p.bucket, pick: pick, keep: pick === "skip" || pick === "mixed" ? null : L[pick], complete: isDecided(p),
        proposed: p.proposed ? p.proposed.pick : null, fingerprint: p.fingerprint,
        a: p.a ? { file: p.a.file, id: p.a.id || null } : null,
        b: p.b ? { file: p.b.file, id: p.b.id || null } : null,
        items: decisions[p.id].items
      };
    });
    var file = {
      format: "presenter-garage/decisions", version: 2, decided: new Date().toISOString(),
      compare: { created: data.created, a: { label: L.a, root: data.sources.a.root }, b: { label: L.b, root: data.sources.b.root }, base: data.base },
      undecided: data.pairs.filter(function (p) { return p.bucket !== "identical" && !isDecided(p); }).length,
      decisions: list
    };
    var url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2) + "\n"], { type: "application/json" }));
    var a = el("a", { href: url, download: "decisions.json" });
    document.body.appendChild(a);
    a.click();
    // Revoked later: revoking straight after click() cancels the download in Safari.
    setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 1000);
  });

  $("load").addEventListener("change", function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    file.text().then(function (text) {
      var loaded = JSON.parse(text);
      if (loaded.format !== "presenter-garage/decisions") throw new Error("not a decisions.json");
      // Picks are "a" and "b", so a file from another comparison, or from
      // this one with its sides the other way round, would keep the wrong version.
      var c = loaded.compare || {}, ours = { a: { label: L.a, root: data.sources.a.root }, b: { label: L.b, root: data.sources.b.root } };
      var same = function (x, y) { return x && x.label === y.label && x.root === y.root; };
      if (!same(c.a, ours.a) || !same(c.b, ours.b)) {
        var swapped = same(c.a, ours.b) && same(c.b, ours.a);
        throw new Error(swapped
          ? "it was made with " + L.b + " and " + L.a + " the other way round"
          : "it is for another comparison (" + (c.a && c.a.label) + " against " + (c.b && c.b.label) + ")");
      }
      var applied = 0, unknown = 0;
      var valid = function (p, pick) { return pick === "skip" || (pick === "a" && p.a) || (pick === "b" && p.b); };
      loaded.decisions.forEach(function (d) {
        var p = byId[d.id];
        // A song that reads otherwise now has other items: its picks were made on something else.
        if (!p || (d.fingerprint && d.fingerprint !== p.fingerprint)) { unknown++; return; }
        if (loaded.version === 1 || !d.items) {
          if (valid(p, d.pick)) { decisions[d.id] = filled(p, d.pick); applied++; } else unknown++;
          return;
        }
        var state = { items: {}, fingerprint: p.fingerprint };
        if (valid(p, d.pick)) state.song = d.pick;
        itemsOf(p).forEach(function (it) { if (valid(p, d.items[it.id])) state.items[it.id] = d.items[it.id]; });
        decisions[d.id] = state;
        applied++;
      });
      save();
      applyFilters(shown[at] && shown[at].id);
      alert("Loaded " + applied + " decisions" + (unknown ? "; " + unknown + " name songs this comparison does not have" : "") + ".");
    }).catch(function (err) { alert("Could not load that file: " + err.message); });
    e.target.value = "";
  });

  setView(view);
})();
`;
