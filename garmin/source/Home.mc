// Home: who is paired, the upload status, and START for the match list.
using Toybox.WatchUi;
using Toybox.Graphics;
using Toybox.Time;
using Toybox.Time.Gregorian;
using Toybox.Lang;
using Toybox.System;

class HomeView extends WatchUi.View {
    function initialize() { View.initialize(); }

    function onUpdate(dc) {
        var s = ref(); var w = dc.getWidth(); var h = dc.getHeight();
        var C = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK); dc.clear();
        dc.setColor(Graphics.COLOR_GREEN, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.22, Graphics.FONT_SMALL, "Sport101 Ref", C);
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.38, Graphics.FONT_XTINY, s.official, C);
        var n = s.fixtures.size();
        dc.drawText(w / 2, h * 0.52, Graphics.FONT_SMALL, n == 0 ? "No matches" : n + (n == 1 ? " match" : " matches"), C);
        dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.68, Graphics.FONT_XTINY, s.msg.equals("") ? "START: matches" : s.msg, C);
        var work = s.get("work");
        if (work != null && work.size() > 0) { dc.drawText(w / 2, h * 0.80, Graphics.FONT_XTINY, "To upload: " + work.size() + " match(es)", C); }
    }
}

class HomeDelegate extends WatchUi.BehaviorDelegate {
    function initialize() { BehaviorDelegate.initialize(); }
    function onSelect() { showMatches(); return true; }
    function onTap(evt) { showMatches(); return true; }
    function onMenu() { showMatches(); return true; }
}

function showMatches() {
    var s = ref(); var paired = s.isPaired();
    var menu = new WatchUi.Menu2({ :title => paired ? "Matches" : "Sport101 Ref" });
    menu.addItem(new WatchUi.MenuItem("New match", paired ? "No fixture: colours and numbers" : "No fixture, uploads once paired", :newQuick, {}));
    for (var i = 0; paired && i < s.fixtures.size(); i += 1) {
        var f = s.fixtures[i];
        var label = teamShort(f["home"]) + " v " + teamShort(f["away"]);
        var sub = kickoffLabel(f["kickoff"]);
        if (f["venue"] != null && !f["venue"].equals("")) { sub = sub + " " + f["venue"]; }
        if (f["status"].equals("live")) { sub = "LIVE " + sub; }
        menu.addItem(new WatchUi.MenuItem(label, sub, i, {}));
    }
    // Unscheduled matches still on the watch
    var q = s.quickIds();
    for (var i = q.size() - 1; i >= 0; i -= 1) {
        var x = s.get("m" + q[i]); if (x == null) { continue; }
        var f = x["fx"];
        var state = x["sub"] == 1 ? (paired ? "to upload" : "pair to upload") : (x["sub"] == 3 ? "refused" : (x["end"] ? "full time" : (x["period"] > 0 ? "in play" : "not started")));
        menu.addItem(new WatchUi.MenuItem(f["home"]["short"] + " v " + f["away"]["short"], "Unscheduled, " + state, "q" + i, {}));
    }
    if (paired) {
        menu.addItem(new WatchUi.MenuItem("Refresh", "Get my matches again", :refresh, {}));
        menu.addItem(new WatchUi.MenuItem("Unpair watch", "For another referee", :unpair, {}));
    } else {
        menu.addItem(new WatchUi.MenuItem("Pair watch", "Enter the code from the phone", :pair, {}));
        menu.addItem(new WatchUi.MenuItem("Exit", null, :exit, {}));
    }
    WatchUi.pushView(menu, new MatchesDelegate(), WatchUi.SLIDE_LEFT);
}

class MatchesDelegate extends WatchUi.Menu2InputDelegate {
    function initialize() { Menu2InputDelegate.initialize(); }
    function onSelect(item) {
        var id = item.getId(); var s = ref();
        if (id == :refresh) { s.refresh(); WatchUi.popView(WatchUi.SLIDE_RIGHT); return; }
        if (id == :pair) { WatchUi.popView(WatchUi.SLIDE_RIGHT); return; }
        if (id == :exit) { System.exit(); }
        if (id == :newQuick) { s.newQuick(); WatchUi.switchToView(new MatchView(), new MatchDelegate(), WatchUi.SLIDE_LEFT); return; }
        if (id instanceof Lang.String) {
            var q = s.quickIds(); var i = id.substring(1, id.length()).toNumber();
            if (i != null && i < q.size() && s.openQuick(q[i])) { WatchUi.switchToView(new MatchView(), new MatchDelegate(), WatchUi.SLIDE_LEFT); }
            return;
        }
        if (id == :unpair) {
            s.unpair();
            var v = new PairView();
            WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);
            WatchUi.switchToView(v, new PairDelegate(v), WatchUi.SLIDE_LEFT);
            return;
        }
        s.open(s.fixtures[id]);
        WatchUi.switchToView(new MatchView(), new MatchDelegate(), WatchUi.SLIDE_LEFT);
    }
}

/** "MFAL" for a team: its short name, or the first four letters. */
function teamShort(t) {
    var s = t["short"];
    if (s != null && !s.equals("")) { return s; }
    var n = t["name"]; if (n == null) { return "?"; }
    return (n.length() > 4 ? n.substring(0, 4) : n).toUpper();
}

/** "Sat 14:30" in the watch's time zone, from the server's UTC time. */
function kickoffLabel(iso) {
    if (iso == null || iso.length() < 16) { return ""; }
    try {
        var mo = Gregorian.moment({ :year => iso.substring(0, 4).toNumber(), :month => iso.substring(5, 7).toNumber(),
            :day => iso.substring(8, 10).toNumber(), :hour => iso.substring(11, 13).toNumber(), :minute => iso.substring(14, 16).toNumber(), :second => 0 });
        var i = Gregorian.info(mo, Time.FORMAT_MEDIUM);
        return Lang.format("$1$ $2$:$3$", [i.day_of_week, i.hour.format("%02d"), i.min.format("%02d")]);
    } catch (e) {
        return iso.substring(11, 16);
    }
}

/** A jersey colour from "#d32f2f", or the fallback. */
function colourOf(hex, fallback) {
    if (hex == null || hex.length() != 7) { return fallback; }
    var n = hex.substring(1, 7).toNumberWithBase(16);
    if (n == null) { return fallback; }
    return lowColourScreen() ? vivid(n) : n;
}

/** Memory-in-pixel screens (Forerunner 255/745, fenix 6/7, Instinct) show 64 colours: a muted jersey colour such as
    #C0392B is rounded to a brownish 0xAA5555. AMOLED screens (epix, Venu, Forerunner 265/965) show it as it is. */
function lowColourScreen() {
    var ds = System.getDeviceSettings();
    return !((ds has :requiresBurnInProtection) && ds.requiresBurnInProtection);
}

/** The jersey colours of the Match Centre (src/ruleset.ts JERSEY_COLOURS) and of the watch (Store.mc COLOURS) as they should look on a 64-colour
    screen, so each stays itself and no two look alike (black becomes dark grey to show on the black background).
    Any other colour is rounded to the nearest of the four levels those screens have (0x00, 0x55, 0xAA, 0xFF). */
function vivid(n) {
    var map = { 0xd32f2f => 0xFF0000, 0x7b1f2b => 0xAA0000, 0xf57c00 => 0xFF5500, 0xf2b705 => 0xFFAA00,
                0xffe14d => 0xFFFF00, 0x2e7d32 => 0x00AA00, 0x7cc576 => 0x55FF55, 0x5aa9ff => 0x55AAFF,
                0x1e5bd6 => 0x0055FF, 0x1b2a4a => 0x0000AA, 0x6a3fa0 => 0x5500AA, 0xe75a9b => 0xFF55AA,
                0x111111 => 0x555555, 0x8a8f93 => 0xAAAAAA, 0xf4f4f4 => 0xFFFFFF,
                // the watch's own colours for unscheduled matches (Store.mc COLOURS)
                0xfbc02d => 0xFFFF00, 0x212121 => 0x555555, 0xfafafa => 0xFFFFFF, 0xef6c00 => 0xFF5500,
                0x4fc3f7 => 0x55AAFF, 0x6a1b9a => 0x5500AA, 0xc9a227 => 0xFFAA00 };
    var m = map[n];
    if (m != null) { return m; }
    return (level((n >> 16) & 0xFF) << 16) | (level((n >> 8) & 0xFF) << 8) | level(n & 0xFF);
}
function level(v) { return v < 0x2B ? 0x00 : (v < 0x80 ? 0x55 : (v < 0xD5 ? 0xAA : 0xFF)); }

/** 83400 -> "01:23"; below zero -> "+00:12" (time over). */
function mmss(ms) {
    var neg = ms < 0; var t = (neg ? -ms : ms) / 1000;
    var s = (t / 60).toNumber().format("%02d") + ":" + (t % 60).toNumber().format("%02d");
    return neg ? "+" + s : s;
}
