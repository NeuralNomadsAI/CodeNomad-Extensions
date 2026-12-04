// MIT License — Copyright (c) 2026 NeuralNomadsAI
// Design: a light table for the images the Design agent creates in a project's Images
// conversation. The panel only reads, and writes requests into the message box: it never sends
// a message, generates an image or writes a file.
const rune = require("@rune/ui");
const codenomad = require("@codenomad");
const locales = require("@self/locales");

function compact(children) {
  if (!Array.isArray(children)) return [];
  return children.filter((child) => child != null && child !== false);
}

const ui = Object.assign(Object.create(rune), {
  col(props, children) {
    return rune.col(props, compact(children));
  },
  row(props, children) {
    return rune.row(props, compact(children));
  },
});

const RECIPES = ["app-icon", "logo", "illustration", "ui-mockup", "banner", "free"];
const DIRECTIONS = ["minimal", "friendly", "technical", "editorial", "bold"];
// Shortcut identifiers known to each Design content version (skills `design-*`).
const CONTENT = { 1: { recipes: RECIPES, directions: DIRECTIONS } };
const NEW_CONVERSATION_AFTER = 20;
const EMPTY_PAGES = 8;

let context = codenomad.context();
let words = locales.en;
let epoch = 0;
let status = null;
let conv = null;
let entries = [];
let cursor = null;
let galleryState = "idle";
let loading = false;
let reloadAgain = false;
let statusBusy = false;
let statusAgain = false;
let selection = [];
let comparing = false;
let viewing = null;
let perTurn = 3;
let perTurnChosen = false;
let direction = 0;
let notice = "";
let gensOpen = null;
let moreOpen = true;

function say(key, vars) {
  const text = words[key] || locales.en[key] || key;
  return text.replace(/\{(\w+)\}/g, (match, name) => {
    const value = vars && vars[name];
    return value != null ? String(value) : match;
  });
}

function word(group, id) {
  return (words[group] && words[group][id]) || locales.en[group][id];
}

function keyOf(target) {
  return `${target.messageID}/${target.part}/${target.index ?? ""}/${target.digest}`;
}

function images() {
  return entries.filter((entry) => entry.kind === "image");
}

function isImages() {
  return conv != null && conv.displayedIsImages === true;
}

function canPrefill() {
  return codenomad.composer != null && isImages();
}

function referenceable(entry) {
  return entry.origin === "proven" && entry.label != null;
}

// A file name can never become a `{{n}}` marker of the request.
function named(entry) {
  return (entry.label || "").replace(/[{}]/g, "");
}

function labelOf(entry) {
  return entry.label || say("outside");
}

function when(time, style) {
  return time != null ? codenomad.formatTime(time, style) : "—";
}

async function prefill(text, refs) {
  notice = "";
  const result = await codenomad.composer.prefill({ text, refs });
  const keys = {
    added: "added",
    busy: "busy",
    "no-session": "noSessionPrefill",
    "too-long": "tooLong",
    invalid: "invalid",
  };
  notice = say(keys[result] || "failed");
}

async function openConversation(mode) {
  notice = "";
  const result =
    mode === "new"
      ? await codenomad.conversation.startNew()
      : await codenomad.conversation.open();
  if (!(result && result.opened)) {
    notice = say("openFailed");
  }
}

function known() {
  if (!status || status.designAgent === "absent") {
    return { recipes: [], directions: [] };
  }
  if (status.designAgent === "user") {
    return CONTENT[1];
  }
  let best = null;
  for (const key of Object.keys(CONTENT)) {
    const version = Number(key);
    if (version <= (status.contentVersion || 0) && (best == null || version > best)) {
      best = version;
    }
  }
  return best != null ? CONTENT[best] : { recipes: [], directions: [] };
}

async function page(from) {
  let result = null;
  let position = from;
  // Eight empty bounded pages per gesture; Older continues.
  for (let i = 0; i < EMPTY_PAGES; i += 1) {
    result = await codenomad.images.list(position);
    if (!result || result.status !== "page" || result.entries.length > 0 || !result.cursor) {
      break;
    }
    position = result.cursor;
  }
  return result;
}

async function loadGallery(older) {
  if (!codenomad.images) {
    galleryState = "noapi";
    return;
  }
  if (loading) {
    reloadAgain = reloadAgain || !older;
    return;
  }
  const at = epoch;
  loading = true;
  if (!older) {
    galleryState = "loading";
  }
  if (!context.sessionId) {
    entries = [];
    cursor = null;
    galleryState = "ready";
  } else {
    let result = await page(older ? cursor : null);
    if (at !== epoch) {
      return;
    }
    // A changed undo boundary or Location restarts from the first page.
    if (result && result.status === "blocked" && result.reason === "conflict") {
      older = false;
      result = await page(null);
      if (at !== epoch) {
        return;
      }
    }
    if (result && result.status === "page") {
      if (older) {
        for (const entry of result.entries) {
          entries.push(entry);
        }
      } else {
        entries = result.entries;
      }
      cursor = result.cursor;
      galleryState = "ready";
    } else {
      galleryState = "error";
      if (!older) {
        entries = [];
        cursor = null;
      }
    }
  }
  loading = false;
  if (reloadAgain) {
    reloadAgain = false;
    await loadGallery(false);
  }
}

async function refreshStatus() {
  if (statusBusy) {
    statusAgain = true;
    return;
  }
  statusBusy = true;
  const at = epoch;
  const nextStatus = codenomad.images ? await codenomad.images.status() : null;
  let nextConv = codenomad.conversation ? await codenomad.conversation.status() : null;
  if (codenomad.conversation && !nextConv) {
    nextConv = { lookup: "unknown", displayedIsImages: isImages() };
  }
  if (at === epoch) {
    status = nextStatus;
    conv = nextConv;
    statusBusy = false;
    if (statusAgain) {
      statusAgain = false;
      await refreshStatus();
    }
  }
}

function reset() {
  epoch += 1;
  status = null;
  conv = null;
  entries = [];
  cursor = null;
  selection = [];
  comparing = false;
  viewing = null;
  notice = "";
  gensOpen = null;
  loading = false;
  reloadAgain = false;
  statusBusy = false;
  statusAgain = false;
  task.spawn(loadGallery, false);
  task.spawn(refreshStatus);
}

function muted(text) {
  return ui.text(text, { color: "muted", size: 12 });
}

function heading(text) {
  return ui.text(text, { weight: "semibold", size: 13 });
}

function note(key) {
  return ui.col({ key: "note-" + key, w: "full", pad: 8, border: "border", fill: "inset" }, [
    ui.text(say(key), { size: 12, maxLines: 8 }),
  ]);
}

function buttons(children) {
  return ui.row({ w: "full", gap: 8, wrap: true, align: "center" }, children);
}

function card() {
  if (!codenomad.conversation || !conv) {
    return null;
  }
  const startNew = ui.button(say("newConversation"), {
    onPress() {
      task.spawn(openConversation, "new");
    },
  });
  let body;
  if (isImages()) {
    body = [
      images().length > NEW_CONVERSATION_AFTER ? muted(say("newHint")) : null,
      buttons([startNew]),
    ];
  } else if (conv.lookup === "absent") {
    let ready = null;
    if (status) {
      const agent = { present: "readyAgent", user: "readyUserAgent" };
      ready = muted(
        [
          say(status.generation === "available" ? "readyGen" : "readyGenOff"),
          say(status.imageModels ? "readyModels" : "readyNoModels"),
          say(agent[status.designAgent] || "readyNoAgent"),
        ].join(" · "),
      );
    }
    body = [
      heading(say("s1Title")),
      ui.text(say("s1Body"), { size: 12 }),
      ready,
      buttons([
        ui.button(say("s1Start"), {
          onPress() {
            task.spawn(openConversation, "open");
          },
        }),
      ]),
    ];
  } else if (conv.lookup === "found") {
    const date = when(conv.lastUsed, "date");
    const line =
      conv.imageCount == null
        ? say("foundNoCount", { date })
        : say("found", { count: conv.imageCount, date });
    body = [
      ui.text(line, { size: 12 }),
      buttons([
        ui.button(say("open"), {
          onPress() {
            task.spawn(openConversation, "open");
          },
        }),
        startNew,
      ]),
    ];
  } else {
    body = [
      ui.text(say("s1u"), { size: 12 }),
      buttons([
        ui.button(say("retryCheck"), {
          onPress() {
            task.spawn(refreshStatus);
          },
        }),
      ]),
    ];
  }
  return ui.col({ key: "card", w: "full", pad: 10, gap: 8, border: "border", fill: "surface" }, body);
}

function shortcuts() {
  const recipes = canPrefill() ? known().recipes : [];
  if (recipes.length === 0) {
    return null;
  }
  const row = recipes.map((id) =>
    ui.button(word("R", id), {
      key: "recipe-" + id,
      onPress() {
        task.spawn(prefill, say("recipeText", { recipe: word("R", id), id, count: perTurn }));
      },
    }),
  );
  return ui.col({ key: "shortcuts", w: "full", gap: 6 }, [heading(say("startFrom")), buttons(row)]);
}

function generationState(entry, proven) {
  if (entry.tool === "streaming" || entry.tool === "running") {
    return "gPreparing";
  }
  if (entry.tool === "error") {
    return "gFailed";
  }
  if (entry.tool !== "completed") {
    return "gUnknown";
  }
  const outcomes = {
    completed: proven[entry.key] ? "gDone" : "gNoRead",
    error: "gFailed",
    cancelled: "gCancelled",
    unknown: "gLaunched",
  };
  return outcomes[entry.outcome] || "gUnknown";
}

// Retry names its own generation as text, never as a reference.
function retryRequest(entry) {
  const time = when(entry.time, "medium");
  let prompt = (entry.prompt || "").replace(/[{}`]/g, "").replace(/\s+/g, " ");
  if (prompt === "") {
    return say("retryText", { time, count: perTurn });
  }
  const chars = Array.from(prompt);
  if (chars.length > 120) {
    prompt = chars.slice(0, 119).join("") + "…";
  }
  return say("retryPromptText", { time, prompt, count: perTurn });
}

function generations() {
  const list = [];
  const proven = {};
  let attention = false;
  for (const entry of images()) {
    if (entry.generationKey) {
      proven[entry.generationKey] = true;
    }
  }
  const rows = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.kind === "generation") {
      const state = generationState(entry, proven);
      attention = attention || state !== "gDone";
      list.push(entry);
      rows.push(
        ui.col({ key: "gen-" + index, w: "full", gap: 4, py: 6 }, [
          ui.row({ gap: 8, align: "center", wrap: true }, [
            ui.text(say(state), {
              weight: "semibold",
              size: 12,
              color: state === "gFailed" ? "danger" : "text",
            }),
            entry.time != null ? muted(when(entry.time, "time")) : null,
            entry.model ? muted(entry.model) : null,
          ]),
          entry.prompt
            ? ui.text(entry.prompt + (entry.promptTruncated ? " " + say("truncated") : ""), {
                size: 12,
                color: "muted",
                maxLines: 3,
              })
            : null,
          canPrefill() && state === "gFailed"
            ? buttons([
                ui.button(say("retry"), {
                  onPress() {
                    task.spawn(prefill, retryRequest(entry));
                  },
                }),
              ])
            : null,
          canPrefill() && state === "gNoRead"
            ? buttons([
                ui.button(say("askShow"), {
                  onPress() {
                    task.spawn(prefill, say("askShowText"), [entry.target]);
                  },
                }),
              ])
            : null,
        ]),
      );
    }
  }
  if (list.length === 0) {
    return null;
  }
  const open = gensOpen == null ? attention : gensOpen;
  return ui.col({ key: "gens", w: "full", gap: 2 }, [
    ui.row(
      {
        key: "gens-toggle",
        w: "full",
        gap: 6,
        align: "center",
        role: "button",
        focusable: true,
        hover: "hover",
        onPress() {
          gensOpen = !open;
        },
      },
      [
        ui.text(open ? "▾" : "▸", { size: 12, color: "muted" }),
        heading(say("generations", { count: list.length })),
      ],
    ),
    open ? ui.col({ w: "full" }, rows) : null,
  ]);
}

function select(key) {
  if (!comparing) {
    selection = selection[0] === key ? [] : [key];
    return;
  }
  const kept = selection.filter((item) => item !== key);
  if (kept.length === selection.length) {
    kept.push(key);
  }
  selection = kept.length >= 2 ? [kept[kept.length - 2], kept[kept.length - 1]] : kept;
}

function tile(entry) {
  const key = keyOf(entry.target);
  const chosen = selection.includes(key);
  return ui.col(
    {
      key: "tile-" + key,
      w: "full",
      minW: 0,
      role: "button",
      label: labelOf(entry),
      focusable: true,
      selected: chosen,
      border: chosen ? "accent" : "border",
      borderWidth: chosen ? 2 : 1,
      fill: "surface",
      hover: "hover",
      onPress() {
        select(key);
      },
    },
    [
      ui.col({ w: "full", aspect: 1, center: true, clip: true }, [
        ui.image({ target: entry.target, thumbnail: true, contain: true, label: labelOf(entry) }, [
          muted(say("preview")),
        ]),
      ]),
      ui.col({ w: "full", minW: 0, px: 6, py: 4, gap: 2 }, [
        ui.text(labelOf(entry), { size: 12, truncate: true, w: "full", minW: 0 }),
        entry.origin !== "proven"
          ? ui.text(say("unverifiable"), { size: 10, color: "muted", truncate: true })
          : null,
      ]),
    ],
  );
}

function figure(entry) {
  const sizes = [muted(say("smallSizes"))];
  for (const side of [16, 32, 64]) {
    sizes.push(
      ui.image({ key: "size-" + side, target: entry.target, thumbnail: true, size: side, label: "" }, []),
    );
  }
  return ui.col(
    {
      key: "figure-" + keyOf(entry.target),
      w: comparing ? undefined : "full",
      grow: 1,
      minW: 140,
      gap: 6,
    },
    [
      ui.col({ w: "full", fill: "surface", border: "border" }, [
        ui.image({ target: entry.target, thumbnail: true, label: labelOf(entry) }, [
          ui.col({ pad: 24 }, [muted(say("preview"))]),
        ]),
      ]),
      ui.text(labelOf(entry) + (entry.model ? " · " + entry.model : ""), {
        size: 12,
        color: "muted",
      }),
      ui.row({ gap: 8, align: "end" }, sizes),
    ],
  );
}

// Lineage by opaque generation keys; a key without a loaded image is in older pages.
function lineage(label, keys, others) {
  const list = images();
  const chips = keys.map((key) => {
    const target = list.find((entry) => entry.generationKey === key);
    return target
      ? ui.button(labelOf(target), {
          onPress() {
            selection = [keyOf(target.target)];
          },
        })
      : muted(say("olderParent"));
  });
  if (others && others > 0) {
    chips.push(muted(say("otherRefs", { count: others })));
  }
  return ui.col({ key: "lineage-" + label, w: "full", gap: 4 }, [muted(say(label)), buttons(chips)]);
}

function fact(label, value) {
  return ui.col({ w: "full", minW: 0, gap: 2 }, [muted(label), ui.text(value, { size: 12, maxLines: 12 })]);
}

function selectionBox() {
  const list = images();
  const byKey = {};
  for (const entry of list) {
    byKey[keyOf(entry.target)] = entry;
  }
  selection = selection.filter((key) => byKey[key] != null);
  if (!comparing && selection.length === 0) {
    return null;
  }
  if (comparing) {
    if (selection.length < 2) {
      return muted(say("compareHint"));
    }
    return ui.row({ key: "pair", w: "full", gap: 8, wrap: true }, [
      figure(byKey[selection[0]]),
      figure(byKey[selection[1]]),
    ]);
  }
  const entry = byKey[selection[0]];
  const facts = [];
  // An unverifiable origin shows pixels only: no prompt, model or parents.
  if (entry.origin === "proven") {
    if (entry.prompt) {
      facts.push(
        fact(say("prompt"), entry.prompt + (entry.promptTruncated ? " " + say("truncated") : "")),
      );
    }
    if (entry.model) {
      facts.push(fact(say("model"), entry.model));
    }
    if ((entry.parentKeys && entry.parentKeys.length > 0) || (entry.otherRefs || 0) > 0) {
      facts.push(lineage("parents", entry.parentKeys || [], entry.otherRefs));
    }
    const children = [];
    const seen = {};
    for (const item of list) {
      if (
        item.generationKey &&
        item.generationKey !== entry.generationKey &&
        item.parentKeys &&
        item.parentKeys.includes(entry.generationKey) &&
        !seen[item.generationKey]
      ) {
        seen[item.generationKey] = true;
        children.push(item.generationKey);
      }
    }
    if (children.length > 0) {
      facts.push(lineage("children", children));
    }
  } else {
    facts.push(muted(say("unverifiable")));
  }
  const actions = [
    ui.button(say("view"), {
      onPress() {
        const index = list.indexOf(entry);
        viewing = index >= 0 ? index : null;
      },
    }),
  ];
  let more = null;
  if (canPrefill()) {
    const usable = referenceable(entry);
    const refs = [entry.target];
    const label = named(entry);
    actions.push(
      ui.button(say("refine"), {
        disabled: !usable,
        onPress() {
          task.spawn(prefill, say("refineText", { label, count: perTurn }), refs);
        },
      }),
    );
    actions.push(
      ui.button("⋯", {
        label: say("more"),
        onPress() {
          moreOpen = !moreOpen;
        },
      }),
    );
    if (moreOpen) {
      const directions = known().directions;
      const names = directions.map((id) => word("D", id));
      const id = directions[Math.min(direction, Math.max(directions.length - 1, 0))];
      more = ui.col({ key: "more", w: "full", gap: 8 }, [
        buttons([
          ui.button(say("variants"), {
            disabled: !usable,
            onPress() {
              task.spawn(prefill, say("variantsText", { label, count: perTurn }), refs);
            },
          }),
          ui.button(say("save"), {
            disabled: !usable,
            onPress() {
              task.spawn(prefill, say("saveText"), refs);
            },
          }),
        ]),
        directions.length > 0
          ? ui.choice({
              key: "direction",
              label: say("direction"),
              options: names,
              selected: direction,
              onChange(event) {
                direction = event.index;
              },
            })
          : null,
        directions.length > 0
          ? buttons([
              ui.button(say("apply"), {
                disabled: !usable,
                onPress() {
                  task.spawn(
                    prefill,
                    say("directionText", { direction: word("D", id), id, label, count: perTurn }),
                    refs,
                  );
                },
              }),
            ])
          : null,
        !usable ? muted(say("refOnlyProven")) : null,
      ]);
    }
  }
  return ui.col({ key: "selection", w: "full", gap: 8 }, [
    figure(entry),
    ui.col({ w: "full", gap: 6 }, facts),
    buttons(actions),
    more,
  ]);
}

function series() {
  const groups = {};
  const order = [];
  for (const entry of images()) {
    const key = String(entry.series);
    if (!groups[key]) {
      groups[key] = [];
      order.push(key);
    }
    groups[key].push(entry);
  }
  return order.map((id) => {
    const group = groups[id];
    const tiles = group.map((entry) => tile(entry));
    return ui.col({ key: "series-" + id, w: "full", gap: 6 }, [
      muted(
        say("series", { time: when(group[0].time, "medium") }) +
          " · " +
          say("imageCount", { count: group.length }),
      ),
      ui.box({ w: "full", cols: 3, gap: 8 }, tiles),
    ]);
  });
}

function galleryStatus(count) {
  if (galleryState === "loading") {
    return say("loading");
  }
  if (galleryState === "error") {
    return say("unavailable");
  }
  if (galleryState === "noapi") {
    return say("noApi");
  }
  if (!context.sessionId) {
    return say("noSession");
  }
  if (count === 0 && galleryState === "ready") {
    return say(isImages() ? "emptyImages" : "emptyOther");
  }
  return null;
}

function viewer(list) {
  const entry = list[viewing];
  function step(by) {
    return function () {
      viewing = Math.max(0, Math.min(list.length - 1, viewing + by));
    };
  }
  return ui.col({ key: "viewer", w: "full", h: "full", fill: "background", pad: 12, gap: 8 }, [
    ui.row({ w: "full", gap: 8, align: "center" }, [
      ui.text(labelOf(entry), { weight: "semibold", size: 13, truncate: true, grow: 1 }),
      ui.button("‹", { disabled: viewing <= 0, onPress: step(-1) }),
      ui.button("›", { disabled: viewing >= list.length - 1, onPress: step(1) }),
      ui.button(say("close"), {
        onPress() {
          viewing = null;
        },
      }),
    ]),
    ui.col({ w: "full", grow: 1, scrollY: true, center: true }, [
      ui.image({ target: entry.target, thumbnail: false, label: labelOf(entry) }, [
        muted(say("preview")),
      ]),
    ]),
  ]);
}

function render() {
  const list = images();
  if (viewing != null && list[viewing]) {
    return viewer(list);
  }
  viewing = null;
  const notes = [];
  if (status) {
    if (status.designAgent === "absent") notes.push(note("s2"));
    else if (status.designAgent === "user") notes.push(note("s2u"));
    if (status.generation === "disabled") notes.push(note("s3"));
    else if (status.generation === "unsupported") notes.push(note("s3x"));
    if (status.imageModels === false) notes.push(note("s4"));
    if (status.chatModelSeesImages === false) notes.push(note("s14"));
  }
  if (conv && conv.gitExclusion === "unavailable") {
    notes.push(note("s17"));
  }
  const where = !context.sessionId ? "whereNone" : isImages() ? "whereImages" : "whereOther";
  const state = galleryStatus(list.length);
  return ui.col(
    { key: "design", w: "full", h: "full", fill: "background", scrollY: true, pad: 12, gap: 12 },
    [
      ui.row({ key: "bar", w: "full", gap: 8, align: "center", wrap: true }, [
        ui.text(say("heading"), { weight: "semibold", size: 14 }),
        muted(say(where)),
        ui.spacer(),
        ui.button("↻", {
          label: say("refresh"),
          disabled: loading,
          onPress() {
            task.spawn(loadGallery, false);
            task.spawn(refreshStatus);
          },
        }),
      ]),
      canPrefill()
        ? ui.row({ key: "turns", w: "full", gap: 8, align: "center" }, [
            muted(say("perTurn")),
            ui.choice({
              label: say("perTurn"),
              options: ["1", "2", "3", "4"],
              selected: perTurn - 1,
              onChange(event) {
                perTurnChosen = true;
                perTurn = event.index + 1;
                if (codenomad.preferences) {
                  task.spawn(() => codenomad.preferences.set({ imagesPerTurn: perTurn }));
                }
              },
            }),
          ])
        : null,
      notice !== "" ? ui.text(notice, { key: "notice", size: 12, role: "status" }) : null,
      notes.length > 0 ? ui.col({ key: "notes", w: "full", gap: 6 }, notes) : null,
      card(),
      shortcuts(),
      generations(),
      ui.col({ key: "table", w: "full", gap: 8 }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          heading(say("gallery")),
          list.length > 0 ? muted(say("imageCount", { count: list.length })) : null,
          ui.spacer(),
          ui.button((comparing ? "✓ " : "") + say("compare"), {
            onPress() {
              comparing = !comparing;
              if (!comparing) {
                selection = selection.length > 0 ? [selection[selection.length - 1]] : [];
              }
            },
          }),
        ]),
        state ? ui.text(state, { size: 12, color: "muted", role: "status" }) : null,
        selectionBox(),
        ui.col({ key: "series", w: "full", gap: 12 }, series()),
        cursor && !loading
          ? buttons([
              ui.button(say("older"), {
                onPress() {
                  task.spawn(loadGallery, true);
                },
              }),
            ])
          : null,
      ]),
    ],
  );
}

function follow(value) {
  const changed = context.sessionId !== value.sessionId;
  context = value;
  const language = ((value.locale || "en").match(/^[A-Za-z]+/) || ["en"])[0];
  words = locales[language] || locales.en;
  if (changed) {
    reset();
  }
}

codenomad.contextChanged.Connect(follow);
if (codenomad.images) {
  codenomad.images.changed.Connect((change) => {
    if (change && change.gallery) {
      task.spawn(loadGallery, false);
      task.spawn(refreshStatus);
    } else if (change && change.status) {
      task.spawn(refreshStatus);
    }
  });
}
follow(context);
reset();
if (codenomad.preferences) {
  task.spawn(async () => {
    const stored = await codenomad.preferences.get();
    // A choice the user makes before the stored value arrives wins over that late answer.
    if (
      !perTurnChosen &&
      stored &&
      typeof stored === "object" &&
      typeof stored.imagesPerTurn === "number" &&
      stored.imagesPerTurn >= 1 &&
      stored.imagesPerTurn <= 4
    ) {
      perTurn = Math.floor(stored.imagesPerTurn);
    }
  });
}

module.exports = { render };
