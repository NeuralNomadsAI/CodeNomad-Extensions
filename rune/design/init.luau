-- MIT License — Copyright (c) 2026 NeuralNomadsAI
-- Design: a light table for the images the Design agent creates in a project's Images
-- conversation. The panel only reads, and writes requests into the message box: it never sends
-- a message, generates an image or writes a file.
local rune = require("@rune/ui")
local codenomad = require("@codenomad")

-- A child list written with `if … then node else nil` has holes, and a list with holes has no
-- length: keep its nodes in order whatever is missing.
local function compact(children)
	local keys = {}
	for key in children do
		table.insert(keys, key)
	end
	table.sort(keys)
	local list = table.create(#keys)
	for _, key in keys do
		table.insert(list, children[key])
	end
	return list
end
local ui = setmetatable({
	col = function(props, children) return rune.col(props, compact(children)) end,
	row = function(props, children) return rune.row(props, compact(children)) end,
}, { __index = rune })
local locales = require("@self/locales")

local RECIPES = { "app-icon", "logo", "illustration", "ui-mockup", "banner", "free" }
local DIRECTIONS = { "minimal", "friendly", "technical", "editorial", "bold" }
-- Shortcut identifiers known to each Design content version (skills `design-*`).
local CONTENT = { [1] = { recipes = RECIPES, directions = DIRECTIONS } }
local NEW_CONVERSATION_AFTER, EMPTY_PAGES = 20, 8

local context = codenomad.context()
local words = locales.en
local epoch = 0
local status, conv = nil, nil
local entries, cursor, galleryState, loading, reloadAgain = {}, nil, "idle", false, false
local statusBusy, statusAgain = false, false
local selection, comparing, viewing = {}, false, nil
local perTurn, perTurnChosen, direction = 3, false, 1
local notice, gensOpen, moreOpen = "", nil, true

local function say(key, vars)
	local text = words[key] or locales.en[key] or key
	return (string.gsub(text, "{(%w+)}", function(name)
		local value = vars and vars[name]
		return if value ~= nil then tostring(value) else nil
	end))
end
local function countImages(count)
	return say(if count == 1 then "imageCount.one" else "imageCount.other", { count = count })
end
local function word(group, id)
	return (words[group] and words[group][id]) or locales.en[group][id]
end
local function keyOf(target)
	return `{target.messageID}/{target.part}/{target.index or ""}/{target.digest}`
end
local function images()
	local list = {}
	for _, entry in entries do
		if entry.kind == "image" then
			table.insert(list, entry)
		end
	end
	return list
end
local function isImages()
	return conv ~= nil and conv.displayedIsImages == true
end
local function canPrefill()
	return codenomad.composer ~= nil and isImages()
end
local function referenceable(entry)
	return entry.origin == "proven" and entry.label ~= nil
end
-- A file name can never become a `{{n}}` marker of the request.
local function named(entry)
	return (string.gsub(entry.label or "", "[{}]", ""))
end
local function labelOf(entry)
	return entry.label or say("outside")
end
local function when(time, style)
	return if time then codenomad.formatTime(time, style) else "—"
end

local function prefill(text, refs)
	notice = ""
	local result = codenomad.composer.prefill({ text = text, refs = refs })
	local keys = { added = "added", busy = "busy", ["no-session"] = "noSessionPrefill", ["too-long"] = "tooLong", invalid = "invalid" }
	notice = say(keys[result] or "failed")
end
local function openConversation(mode)
	notice = ""
	local result = if mode == "new" then codenomad.conversation.startNew() else codenomad.conversation.open()
	if not (result and result.opened) then
		notice = say("openFailed")
	end
end

local function known()
	if not status or status.designAgent == "absent" then
		return { recipes = {}, directions = {} }
	end
	if status.designAgent == "user" then
		return CONTENT[1]
	end
	local best = nil
	for version, content in CONTENT do
		if version <= (status.contentVersion or 0) and (not best or version > best) then
			best = version
		end
	end
	return if best then CONTENT[best] else { recipes = {}, directions = {} }
end

local function page(from)
	local result, position = nil, from
	-- Eight empty bounded pages per gesture; Older continues.
	for _ = 1, EMPTY_PAGES do
		result = codenomad.images.list(position)
		if not result or result.status ~= "page" or #result.entries > 0 or not result.cursor then
			break
		end
		position = result.cursor
	end
	return result
end
local function loadGallery(older)
	if not codenomad.images then
		galleryState = "noapi"
		return
	end
	if loading then
		reloadAgain = reloadAgain or not older
		return
	end
	local at = epoch
	loading = true
	if not older then
		galleryState = "loading"
	end
	if not context.sessionId then
		entries, cursor, galleryState = {}, nil, "ready"
	else
		local result = page(if older then cursor else nil)
		if at ~= epoch then
			return
		end
		-- A changed undo boundary or Location restarts from the first page.
		if result and result.status == "blocked" and result.reason == "conflict" then
			older = false
			result = page(nil)
			if at ~= epoch then
				return
			end
		end
		if result and result.status == "page" then
			if older then
				for _, entry in result.entries do
					table.insert(entries, entry)
				end
			else
				entries = result.entries
			end
			cursor, galleryState = result.cursor, "ready"
		else
			galleryState = "error"
			if not older then
				entries, cursor = {}, nil
			end
		end
	end
	loading = false
	if reloadAgain then
		reloadAgain = false
		loadGallery(false)
	end
end
local function refreshStatus()
	if statusBusy then
		statusAgain = true
		return
	end
	statusBusy = true
	local at = epoch
	local nextStatus = if codenomad.images then codenomad.images.status() else nil
	local nextConv = if codenomad.conversation then codenomad.conversation.status() else nil
	if codenomad.conversation and not nextConv then
		nextConv = { lookup = "unknown", displayedIsImages = isImages() }
	end
	if at == epoch then
		status, conv, statusBusy = nextStatus, nextConv, false
		if statusAgain then
			statusAgain = false
			refreshStatus()
		end
	end
end
local function reset()
	epoch += 1
	status, conv, entries, cursor = nil, nil, {}, nil
	selection, comparing, viewing, notice, gensOpen = {}, false, nil, "", nil
	loading, reloadAgain, statusBusy, statusAgain = false, false, false, false
	task.spawn(loadGallery, false)
	task.spawn(refreshStatus)
end

local function muted(text)
	return ui.text(text, { color = "muted", size = 12 })
end
local function heading(text)
	return ui.text(text, { weight = "semibold", size = 13 })
end
local function note(key)
	return ui.col({ key = "note-" .. key, w = "full", pad = 8, border = "border", fill = "inset" }, {
		ui.text(say(key), { size = 12, maxLines = 8 }),
	})
end
local function buttons(children)
	return ui.row({ w = "full", gap = 8, wrap = true, align = "center" }, children)
end

local function card()
	if not codenomad.conversation or not conv then
		return nil
	end
	local startNew = ui.button(say("newConversation"), { onPress = function() openConversation("new") end })
	local body
	if isImages() then
		body = { if #images() > NEW_CONVERSATION_AFTER then muted(say("newHint")) else nil, buttons({ startNew }) }
	elseif conv.lookup == "absent" then
		local ready = nil
		if status then
			local agent = { present = "readyAgent", user = "readyUserAgent" }
			ready = muted(table.concat({
				say(if status.generation == "available" then "readyGen" else "readyGenOff"),
				say(if status.imageModels then "readyModels" else "readyNoModels"),
				say(agent[status.designAgent] or "readyNoAgent"),
			}, " · "))
		end
		body = { heading(say("s1Title")), ui.text(say("s1Body"), { size = 12 }), ready, buttons({
			ui.button(say("s1Start"), { onPress = function() openConversation("open") end }),
		}) }
	elseif conv.lookup == "found" then
		local date = when(conv.lastUsed, "date")
		local line = if conv.imageCount == nil then say("foundNoCount", { date = date }) else say("found", { images = countImages(conv.imageCount), date = date })
		body = { ui.text(line, { size = 12 }), buttons({ ui.button(say("open"), { onPress = function() openConversation("open") end }), startNew }) }
	else
		body = { ui.text(say("s1u"), { size = 12 }), buttons({ ui.button(say("retryCheck"), { onPress = refreshStatus }) }) }
	end
	return ui.col({ key = "card", w = "full", pad = 10, gap = 8, border = "border", fill = "surface" }, body)
end

local function shortcuts()
	local recipes = if canPrefill() then known().recipes else {}
	if #recipes == 0 then
		return nil
	end
	local row = {}
	for _, id in recipes do
		table.insert(row, ui.button(word("R", id), { key = "recipe-" .. id, onPress = function()
			prefill(say("recipeText", { recipe = word("R", id), id = id, count = perTurn }))
		end }))
	end
	return ui.col({ key = "shortcuts", w = "full", gap = 6 }, { heading(say("startFrom")), buttons(row) })
end

local function generationState(entry, proven)
	if entry.tool == "streaming" or entry.tool == "running" then
		return "gPreparing"
	elseif entry.tool == "error" then
		return "gFailed"
	elseif entry.tool ~= "completed" then
		return "gUnknown"
	end
	local outcomes = { completed = if proven[entry.key] then "gDone" else "gNoRead", error = "gFailed", cancelled = "gCancelled", unknown = "gLaunched" }
	return outcomes[entry.outcome] or "gUnknown"
end
-- Retry names its own generation as text, never as a reference.
local function retryRequest(entry)
	local time = when(entry.time, "medium")
	local prompt = string.gsub(string.gsub(entry.prompt or "", "[{}`]", ""), "%s+", " ")
	if prompt == "" then
		return say("retryText", { time = time, count = perTurn })
	end
	if utf8.len(prompt) and utf8.len(prompt) > 120 then
		prompt = string.sub(prompt, 1, (utf8.offset(prompt, 120) or 120) - 1) .. "…"
	end
	return say("retryPromptText", { time = time, prompt = prompt, count = perTurn })
end
local function generations()
	local list, proven, attention = {}, {}, false
	for _, entry in images() do
		if entry.generationKey then
			proven[entry.generationKey] = true
		end
	end
	local rows = {}
	for index, entry in entries do
		if entry.kind == "generation" then
			local state = generationState(entry, proven)
			attention = attention or state ~= "gDone"
			table.insert(list, entry)
			table.insert(rows, ui.col({ key = "gen-" .. index, w = "full", gap = 4, py = 6 }, {
				ui.row({ gap = 8, align = "center", wrap = true }, {
					ui.text(say(state), { weight = "semibold", size = 12, color = if state == "gFailed" then "danger" else "text" }),
					if entry.time then muted(when(entry.time, "time")) else nil,
					if entry.model then muted(entry.model) else nil,
				}),
				if entry.prompt then ui.text(entry.prompt .. (if entry.promptTruncated then " " .. say("truncated") else ""), { size = 12, color = "muted", maxLines = 3 }) else nil,
				if canPrefill() and state == "gFailed" then buttons({ ui.button(say("retry"), { onPress = function() prefill(retryRequest(entry)) end }) }) else nil,
				if canPrefill() and state == "gNoRead" then buttons({ ui.button(say("askShow"), { onPress = function() prefill(say("askShowText"), { entry.target }) end }) }) else nil,
			}))
		end
	end
	if #list == 0 then
		return nil
	end
	local open = if gensOpen == nil then attention else gensOpen
	return ui.col({ key = "gens", w = "full", gap = 2 }, {
		ui.row({ key = "gens-toggle", w = "full", gap = 6, align = "center", role = "button", focusable = true, hover = "hover", onPress = function()
			gensOpen = not open
		end }, { ui.text(if open then "▾" else "▸", { size = 12, color = "muted" }), heading(say("generations", { count = #list })) }),
		if open then ui.col({ w = "full" }, rows) else nil,
	})
end

local function select(key)
	if not comparing then
		selection = if selection[1] == key then {} else { key }
		return
	end
	local kept = {}
	for _, item in selection do
		if item ~= key then
			table.insert(kept, item)
		end
	end
	if #kept == #selection then
		table.insert(kept, key)
	end
	selection = { kept[#kept - 1], kept[#kept] }
	if #kept < 2 then
		selection = kept
	end
end
local function tile(entry)
	local key = keyOf(entry.target)
	local chosen = table.find(selection, key) ~= nil
	return ui.col({ key = "tile-" .. key, w = "full", minW = 0, role = "button", label = labelOf(entry), focusable = true, selected = chosen,
		border = if chosen then "accent" else "border", borderWidth = if chosen then 2 else 1, fill = "surface", hover = "hover",
		onPress = function() select(key) end }, {
		ui.col({ w = "full", aspect = 1, center = true, clip = true }, {
			ui.image({ target = entry.target, thumbnail = true, contain = true, label = labelOf(entry) }, { muted(say("preview")) }),
		}),
		ui.col({ w = "full", minW = 0, px = 6, py = 4, gap = 2 }, {
			ui.text(labelOf(entry), { size = 12, truncate = true, w = "full", minW = 0 }),
			if entry.origin ~= "proven" then ui.text(say("unverifiable"), { size = 10, color = "muted", truncate = true }) else nil,
		}),
	})
end
local function figure(entry)
	local sizes = { muted(say("smallSizes")) }
	for _, side in { 16, 32, 64 } do
		table.insert(sizes, ui.image({ key = "size-" .. side, target = entry.target, thumbnail = true, size = side, label = "" }, {}))
	end
	return ui.col({ key = "figure-" .. keyOf(entry.target), w = if comparing then nil else "full", grow = 1, minW = 140, gap = 6 }, {
		ui.col({ w = "full", fill = "surface", border = "border" }, {
			ui.image({ target = entry.target, thumbnail = true, label = labelOf(entry) }, { ui.col({ pad = 24 }, { muted(say("preview")) }) }),
		}),
		ui.text(labelOf(entry) .. (if entry.model then " · " .. entry.model else ""), { size = 12, color = "muted" }),
		ui.row({ gap = 8, align = "end" }, sizes),
	})
end
-- Lineage by opaque generation keys; a key without a loaded image is in older pages.
local function lineage(label, keys, others)
	local chips = {}
	for _, key in keys do
		local target = nil
		for _, entry in images() do
			if entry.generationKey == key then
				target = entry
				break
			end
		end
		table.insert(chips, if target then ui.button(labelOf(target), { onPress = function() selection = { keyOf(target.target) } end }) else muted(say("olderParent")))
	end
	if others and others > 0 then
		table.insert(chips, muted(say("otherRefs", { count = others })))
	end
	return ui.col({ key = "lineage-" .. label, w = "full", gap = 4 }, { muted(say(label)), buttons(chips) })
end
local function fact(label, value)
	return ui.col({ w = "full", minW = 0, gap = 2 }, { muted(label), ui.text(value, { size = 12, maxLines = 12 }) })
end
local function selectionBox()
	local byKey, list = {}, images()
	for _, entry in list do
		byKey[keyOf(entry.target)] = entry
	end
	local kept = {}
	for _, key in selection do
		if byKey[key] then
			table.insert(kept, key)
		end
	end
	selection = kept
	if not comparing and #selection == 0 then
		return nil
	end
	if comparing then
		if #selection < 2 then
			return muted(say("compareHint"))
		end
		return ui.row({ key = "pair", w = "full", gap = 8, wrap = true }, { figure(byKey[selection[1]]), figure(byKey[selection[2]]) })
	end
	local entry = byKey[selection[1]]
	local facts = {}
	-- An unverifiable origin shows pixels only: no prompt, model or parents.
	if entry.origin == "proven" then
		if entry.prompt then
			table.insert(facts, fact(say("prompt"), entry.prompt .. (if entry.promptTruncated then " " .. say("truncated") else "")))
		end
		if entry.model then
			table.insert(facts, fact(say("model"), entry.model))
		end
		if (entry.parentKeys and #entry.parentKeys > 0) or (entry.otherRefs or 0) > 0 then
			table.insert(facts, lineage("parents", entry.parentKeys or {}, entry.otherRefs))
		end
		local children, seen = {}, {}
		for _, item in list do
			if item.generationKey and item.generationKey ~= entry.generationKey and item.parentKeys and table.find(item.parentKeys, entry.generationKey) and not seen[item.generationKey] then
				seen[item.generationKey] = true
				table.insert(children, item.generationKey)
			end
		end
		if #children > 0 then
			table.insert(facts, lineage("children", children))
		end
	else
		table.insert(facts, muted(say("unverifiable")))
	end
	local actions = { ui.button(say("view"), { onPress = function() viewing = table.find(list, entry) end }) }
	local more = nil
	if canPrefill() then
		local usable, refs, label = referenceable(entry), { entry.target }, named(entry)
		table.insert(actions, ui.button(say("refine"), { disabled = not usable, onPress = function()
			prefill(say("refineText", { label = label, count = perTurn }), refs)
		end }))
		table.insert(actions, ui.button("⋯", { label = say("more"), onPress = function() moreOpen = not moreOpen end }))
		if moreOpen then
			local directions, names = known().directions, {}
			for _, id in directions do
				table.insert(names, word("D", id))
			end
			local id = directions[math.min(direction, math.max(#directions, 1))]
			more = ui.col({ key = "more", w = "full", gap = 8 }, {
				buttons({
					ui.button(say("variants"), { disabled = not usable, onPress = function() prefill(say("variantsText", { label = label, count = perTurn }), refs) end }),
					ui.button(say("save"), { disabled = not usable, onPress = function() prefill(say("saveText"), refs) end }),
				}),
				if #directions > 0 then ui.choice({ key = "direction", label = say("direction"), options = names, selected = direction, onChange = function(event) direction = event.index end }) else nil,
				if #directions > 0 then buttons({ ui.button(say("apply"), { disabled = not usable, onPress = function()
					prefill(say("directionText", { direction = word("D", id), id = id, label = label, count = perTurn }), refs)
				end }) }) else nil,
				if not usable then muted(say("refOnlyProven")) else nil,
			})
		end
	end
	return ui.col({ key = "selection", w = "full", gap = 8 }, { figure(entry), ui.col({ w = "full", gap = 6 }, facts), buttons(actions), more })
end

local function series()
	local groups, order = {}, {}
	for _, entry in images() do
		if not groups[entry.series] then
			groups[entry.series] = {}
			table.insert(order, entry.series)
		end
		table.insert(groups[entry.series], entry)
	end
	local sections = {}
	for _, id in order do
		local group, tiles = groups[id], {}
		for _, entry in group do
			table.insert(tiles, tile(entry))
		end
		table.insert(sections, ui.col({ key = "series-" .. tostring(id), w = "full", gap = 6 }, {
			muted(say("series", { time = when(group[1].time, "medium") }) .. " · " .. countImages(#group)),
			ui.box({ w = "full", cols = 3, gap = 8 }, tiles),
		}))
	end
	return sections
end

local function galleryStatus(count)
	if galleryState == "loading" then
		return say("loading")
	elseif galleryState == "error" then
		return say("unavailable")
	elseif galleryState == "noapi" then
		return say("noApi")
	elseif not context.sessionId then
		return say("noSession")
	elseif count == 0 and galleryState == "ready" then
		return say(if isImages() then "emptyImages" else "emptyOther")
	end
	return nil
end

local function viewer(list)
	local entry = list[viewing]
	local function step(by)
		return function()
			viewing = math.clamp(viewing + by, 1, #list)
		end
	end
	return ui.col({ key = "viewer", w = "full", h = "full", fill = "background", pad = 12, gap = 8 }, {
		ui.row({ w = "full", gap = 8, align = "center" }, {
			ui.text(labelOf(entry), { weight = "semibold", size = 13, truncate = true, grow = 1 }),
			ui.button("‹", { disabled = viewing <= 1, onPress = step(-1) }),
			ui.button("›", { disabled = viewing >= #list, onPress = step(1) }),
			ui.button(say("close"), { onPress = function() viewing = nil end }),
		}),
		ui.col({ w = "full", grow = 1, scrollY = true, center = true }, {
			ui.image({ target = entry.target, thumbnail = false, label = labelOf(entry) }, { muted(say("preview")) }),
		}),
	})
end

local function render()
	local list = images()
	if viewing and list[viewing] then
		return viewer(list)
	end
	viewing = nil
	local notes = {}
	if status then
		if status.designAgent == "absent" then table.insert(notes, note("s2")) elseif status.designAgent == "user" then table.insert(notes, note("s2u")) end
		if status.generation == "disabled" then table.insert(notes, note("s3")) elseif status.generation == "unsupported" then table.insert(notes, note("s3x")) end
		if status.imageModels == false then table.insert(notes, note("s4")) end
		if status.chatModelSeesImages == false then table.insert(notes, note("s14")) end
	end
	if conv and conv.gitExclusion == "unavailable" then
		table.insert(notes, note("s17"))
	end
	local where = if not context.sessionId then "whereNone" elseif isImages() then "whereImages" else "whereOther"
	local state = galleryStatus(#list)
	return ui.col({ key = "design", w = "full", h = "full", fill = "background", scrollY = true, pad = 12, gap = 12 }, {
		ui.row({ key = "bar", w = "full", gap = 8, align = "center", wrap = true }, {
			ui.text(say("heading"), { weight = "semibold", size = 14 }),
			muted(say(where)),
			ui.spacer(),
			ui.button("↻", { label = say("refresh"), disabled = loading, onPress = function()
				task.spawn(loadGallery, false)
				refreshStatus()
			end }),
		}),
		if canPrefill() then ui.row({ key = "turns", w = "full", gap = 8, align = "center" }, {
			muted(say("perTurn")),
			ui.choice({ label = say("perTurn"), options = { "1", "2", "3", "4" }, selected = perTurn, onChange = function(event)
				perTurnChosen, perTurn = true, event.index
				if codenomad.preferences then
					codenomad.preferences.set({ imagesPerTurn = perTurn })
				end
			end }),
		}) else nil,
		if notice ~= "" then ui.text(notice, { key = "notice", size = 12, role = "status" }) else nil,
		if #notes > 0 then ui.col({ key = "notes", w = "full", gap = 6 }, notes) else nil,
		card(),
		shortcuts(),
		generations(),
		ui.col({ key = "table", w = "full", gap = 8 }, {
			ui.row({ w = "full", gap = 8, align = "center" }, {
				heading(say("gallery")),
				if #list > 0 then muted(countImages(#list)) else nil,
				ui.spacer(),
				ui.button((if comparing then "✓ " else "") .. say("compare"), { onPress = function()
					comparing = not comparing
					if not comparing then
						selection = { selection[#selection] }
					end
				end }),
			}),
			if state then ui.text(state, { size = 12, color = "muted", role = "status" }) else nil,
			selectionBox(),
			ui.col({ key = "series", w = "full", gap = 12 }, series()),
			if cursor and not loading then buttons({ ui.button(say("older"), { onPress = function() loadGallery(true) end }) }) else nil,
		}),
	})
end

local function follow(value)
	local changed = context.sessionId ~= value.sessionId
	context = value
	local language = string.match(value.locale or "en", "^%a+") or "en"
	words = locales[language] or locales.en
	if changed then
		reset()
	end
end
codenomad.contextChanged:Connect(follow)
if codenomad.images then
	codenomad.images.changed:Connect(function(change)
		if change and change.gallery then
			task.spawn(loadGallery, false)
			refreshStatus()
		elseif change and change.status then
			refreshStatus()
		end
	end)
end
follow(context)
reset()
if codenomad.preferences then
	task.spawn(function()
		local stored = codenomad.preferences.get()
		-- A choice the user makes before the stored value arrives wins over that late answer.
		if not perTurnChosen and type(stored) == "table" and type(stored.imagesPerTurn) == "number" and stored.imagesPerTurn >= 1 and stored.imagesPerTurn <= 4 then
			perTurn = math.floor(stored.imagesPerTurn)
		end
	end)
end

return { render = render }
