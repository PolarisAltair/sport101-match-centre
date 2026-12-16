// The match screen and everything recorded from it.
//
// Buttons:  START  kick-off / time off / time on / next half
//           UP     home team: try, penalty kick, drop goal, penalty try, card, replacement
//           DOWN   away team: the same
//           BACK   match menu: end of half, full time, extra time (knockout matches, level), back on (HIA / blood), undo, count up/down, setup, leave
// Touchscreen: tap the clock for START, the left score for home, the right score for away.
using Toybox.WatchUi;
using Toybox.Graphics;
using Toybox.System;
using Toybox.Lang;

class MatchView extends WatchUi.View {
    function initialize() { View.initialize(); }

    function onUpdate(dc) {
        var s = ref(); var w = dc.getWidth(); var h = dc.getHeight();
        var C = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK); dc.clear();
        if (s.m == null) { return; }

        // Half, and whether time is off
        var off = s.timeOff();
        dc.setColor(off ? Graphics.COLOR_RED : Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.13, Graphics.FONT_XTINY, off ? "TIME OFF" : s.periodLabel(), C);

        // Clock: time played, or time left (then +over)
        var ms = s.clockMs();
        var shown = s.countDown && s.started() ? s.periodMs() - ms : ms;
        dc.setColor(off ? Graphics.COLOR_RED : Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.31, Graphics.FONT_NUMBER_MEDIUM, mmss(shown), C);

        // Score
        var hc = colourOf(s.fx["home"]["colour"], Graphics.COLOR_BLUE), ac = colourOf(s.fx["away"]["colour"], Graphics.COLOR_ORANGE);
        dc.setColor(hc, Graphics.COLOR_TRANSPARENT); dc.fillRectangle(w * 0.16, h * 0.475, w * 0.26, 3);
        dc.setColor(ac, Graphics.COLOR_TRANSPARENT); dc.fillRectangle(w * 0.58, h * 0.475, w * 0.26, 3);
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w * 0.29, h * 0.44, Graphics.FONT_XTINY, teamShort(s.fx["home"]), C);
        dc.drawText(w * 0.71, h * 0.44, Graphics.FONT_XTINY, teamShort(s.fx["away"]), C);
        dc.drawText(w * 0.29, h * 0.58, Graphics.FONT_NUMBER_MILD, s.points("home").toString(), C);
        dc.drawText(w * 0.71, h * 0.58, Graphics.FONT_NUMBER_MILD, s.points("away").toString(), C);

        // Sin bins, then HIA and blood replacements (up to two lines)
        var b = s.bins(); var y = h * 0.72; var lines = 0;
        for (var i = 0; i < b.size() && lines < 2; i += 1) {
            var x = b[i];
            var who = teamShort(s.fx[x[0]]) + (x[1] != null ? " " + x[1] : "");
            var tag = x[2].equals("yellow") ? "YC" : (x[2].equals("red20") ? "20R" : "RC");
            dc.setColor(x[3] <= 0 ? Graphics.COLOR_GREEN : Graphics.COLOR_YELLOW, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w / 2, y, Graphics.FONT_XTINY, tag + " " + who + "  " + (x[3] <= 0 ? "BACK ON" : mmss(x[3])), C);
            y += h * 0.08; lines += 1;
        }
        var t = s.temps();
        for (var i = 0; i < t.size() && lines < 2; i += 1) {
            var x = t[i];
            var who = teamShort(s.fx[x[0]]) + (x[1] != null ? " " + x[1] : "");
            dc.setColor(x[4] <= 0 ? Graphics.COLOR_RED : Graphics.COLOR_BLUE, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w / 2, y, Graphics.FONT_XTINY, (x[3].equals("hia") ? "HIA " : "BLOOD ") + who + "  " + (x[4] <= 0 ? "TIME UP" : mmss(x[4])), C);
            y += h * 0.08; lines += 1;
        }

        // What to do next, or the upload state
        dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.89, Graphics.FONT_XTINY, footer(s), C);
    }

    function footer(s) {
        if (s.m["lock"]) { return "Recorded on another device"; }
        if (s.ended() && s.isQuick()) {
            if (s.m["sub"] == 2) { return "Result saved"; }
            if (s.m["sub"] == 1) { return s.token == null ? "Saved: pair to upload" : "Uploading..."; }
            if (s.m["sub"] == 3) { return "Upload refused"; }
            return "START: save result";
        }
        if (s.ended()) {
            if (s.m["sub"] == 2) { return "Submitted"; }
            if (s.m["sub"] == 1) { return s.pending() > 0 ? "Sending " + s.pending() + "..." : "Submitting..."; }
            return "START: submit match";
        }
        if (!s.started()) { return "START: kick off"; }
        if (s.between()) { return s.m["period"] >= s.periods() ? "BACK: full time" : "START: 2nd half"; }
        if (s.timeOff()) { return "START: time on"; }
        if (!s.msg.equals("") && !s.online) { return s.msg; }
        return s.pending() > 0 ? s.pending() + " to send" : "UP home  DOWN away";
    }
}

class MatchDelegate extends WatchUi.BehaviorDelegate {
    function initialize() { BehaviorDelegate.initialize(); }

    function onSelect() {
        var s = ref();
        if (s.m["lock"]) { return true; }
        if (s.ended()) { if (s.m["sub"] == 0) { confirm(s.isQuick() ? "Save the result?" : "Submit the match report?", :submit); } return true; }
        if (!s.started()) { s.startPeriod(); }
        else if (s.between()) {
            if (s.m["period"] < s.periods()) { s.startPeriod(); } else { showMatchMenu(); }
        }
        else { s.toggleClock(); }
        WatchUi.requestUpdate();
        return true;
    }
    function onPreviousPage() { return team("home"); }
    function onNextPage() { return team("away"); }
    function onBack() { showMatchMenu(); return true; }
    function onMenu() { showMatchMenu(); return true; }
    function onTap(evt) {
        var p = evt.getCoordinates(); var d = System.getDeviceSettings();
        if (p[1] < d.screenHeight * 0.42) { return onSelect(); }
        return team(p[0] < d.screenWidth / 2 ? "home" : "away");
    }

    function team(side) {
        var s = ref();
        if (s.m["lock"] || s.ended()) { return true; }
        if (!s.started()) { s.msg = "Kick off first (START)"; WatchUi.requestUpdate(); return true; }
        var menu = new WatchUi.Menu2({ :title => teamShort(s.fx[side]) });
        menu.addItem(new WatchUi.MenuItem("Try", null, :addTry, {}));
        menu.addItem(new WatchUi.MenuItem("Penalty kick", "at goal", :pen, {}));
        menu.addItem(new WatchUi.MenuItem("Drop goal", null, :drop, {}));
        menu.addItem(new WatchUi.MenuItem("Penalty try", null, :ptry, {}));
        menu.addItem(new WatchUi.MenuItem("Card", null, :card, {}));
        menu.addItem(new WatchUi.MenuItem("Replacement", "Tactical, injury, HIA, blood", :sub, {}));
        WatchUi.pushView(menu, new TeamDelegate(side), WatchUi.SLIDE_UP);
        return true;
    }
}

// ---------- Team actions ----------
class TeamDelegate extends WatchUi.Menu2InputDelegate {
    hidden var side;
    function initialize(sd) { Menu2InputDelegate.initialize(); side = sd; }
    function onSelect(item) {
        var id = item.getId(); var s = ref();
        var points = id == :addTry || id == :pen || id == :drop || id == :ptry;
        if (points && s.between()) { s.msg = "Start the next half first"; WatchUi.popView(WatchUi.SLIDE_DOWN); return; }
        if (points && s.timeOff()) {
            // Points need the clock running: the same as the other watches
            var menu = new WatchUi.Menu2({ :title => "Points need the clock running" });
            menu.addItem(new WatchUi.MenuItem("Time on & record", null, :go, {}));
            menu.addItem(new WatchUi.MenuItem("Cancel", null, :cancel, {}));
            WatchUi.switchToView(menu, new TimeOnDelegate(side, id), WatchUi.SLIDE_LEFT);
            return;
        }
        teamAction(side, id);
    }
}

class TimeOnDelegate extends WatchUi.Menu2InputDelegate {
    hidden var side; hidden var action;
    function initialize(sd, a) { Menu2InputDelegate.initialize(); side = sd; action = a; }
    function onSelect(item) {
        if (item.getId() == :go) { ref().toggleClock(); teamAction(side, action); }
        else { WatchUi.popView(WatchUi.SLIDE_DOWN); }
    }
}

class PenaltyTryDelegate extends WatchUi.Menu2InputDelegate {
    hidden var side;
    function initialize(sd) { Menu2InputDelegate.initialize(); side = sd; }
    function onSelect(item) {
        if (item.getId() == :yes) { ref().score("penalty_try", side, null); afterScore(); }
        else { WatchUi.popView(WatchUi.SLIDE_DOWN); }
    }
}

/** One team action; the current view (a menu) is replaced by the next step. */
function teamAction(side, id) {
        var s = ref();
        if (id == :addTry) { numberMenu("Try scorer", new Flow(side, "try")); }
        else if (id == :pen) { kickView(new Flow(side, "penalty")); }
        else if (id == :drop) { numberMenu("Drop goal by", new Flow(side, "drop")); }
        else if (id == :ptry) {
            var menu = new WatchUi.Menu2({ :title => "Penalty try" });
            menu.addItem(new WatchUi.MenuItem("Award 7 points", teamShort(s.fx[side]), :yes, {}));
            menu.addItem(new WatchUi.MenuItem("Cancel", null, :no, {}));
            WatchUi.switchToView(menu, new PenaltyTryDelegate(side), WatchUi.SLIDE_LEFT);
        }
        else if (id == :card) {
            var menu = new WatchUi.Menu2({ :title => "Card" });
            var cards = s.rules()["cards"]; var keys = ["yellow", "red20", "red"];
            for (var i = 0; i < keys.size(); i += 1) {
                var c = cards[keys[i]];
                var mins = c == null ? null : s.cardMinutes(keys[i]);
                if (c != null) { menu.addItem(new WatchUi.MenuItem(c["label"] != null ? c["label"] : keys[i], mins != null ? mins + " min" : null, keys[i], {})); }
            }
            WatchUi.switchToView(menu, new CardDelegate(side), WatchUi.SLIDE_LEFT);
        }
        else if (id == :sub) {
            var r = s.rules();
            var menu = new WatchUi.Menu2({ :title => "Replacement" });
            menu.addItem(new WatchUi.MenuItem("Tactical", null, "tactical", {}));
            menu.addItem(new WatchUi.MenuItem("Injury", null, "injury", {}));
            menu.addItem(new WatchUi.MenuItem("HIA", s.orElse(r["hiaMinutes"], 12) + " min real time", "hia", {}));
            menu.addItem(new WatchUi.MenuItem("Blood", s.orElse(r["bloodMinutes"], 15) + " min match time", "blood", {}));
            WatchUi.switchToView(menu, new SubKindDelegate(side), WatchUi.SLIDE_LEFT);
        }
}

class SubKindDelegate extends WatchUi.Menu2InputDelegate {
    hidden var side;
    function initialize(sd) { Menu2InputDelegate.initialize(); side = sd; }
    function onSelect(item) { numberMenu("Player off", new SubFlow(side, item.getId())); }
}

/** A replacement in two steps: the player going off, then the one coming on. */
class SubFlow {
    var side; var kind; var off = null; var step = "off";
    function initialize(sd, k) { side = sd; kind = k; }
    function picked(n) {
        if (step.equals("off")) { off = n; step = "on"; numberMenu("Player on", self); return; }
        ref().sub(kind, side, off, n);
        WatchUi.popView(WatchUi.SLIDE_DOWN);
    }
    /** BACK: nothing is recorded. */
    function backed() { WatchUi.popView(WatchUi.SLIDE_DOWN); }
}

class CardDelegate extends WatchUi.Menu2InputDelegate {
    hidden var side;
    function initialize(sd) { Menu2InputDelegate.initialize(); side = sd; }
    function onSelect(item) { var f = new Flow(side, "card"); f.colour = item.getId(); numberMenu("Card to", f); }
}

/** One recording in steps: who scored, then the conversion and who kicked it. */
class Flow {
    var side; var kind; var colour = null; var made = false; var step = "player";
    function initialize(sd, k) { side = sd; kind = k; }

    /** A shirt number was picked (null: no number). */
    function picked(n) {
        var s = ref();
        if (step.equals("player")) {
            if (kind.equals("try")) { s.score("try", side, n); kind = "conversion"; step = "kick"; kickView(self); return; }
            if (kind.equals("drop")) { s.score("drop_goal", side, n); }
            else if (kind.equals("card")) { s.card(colour, side, n); }
            afterScore(); return;
        }
        // The kicker, after a conversion or penalty kick
        if (kind.equals("conversion")) { if (made) { s.score("conversion", side, n); } else { s.kickMissed("conversion", side, n); } }
        else { if (made) { s.score("penalty_goal", side, n); } else { s.kickMissed("penalty", side, n); } }
        afterScore();
    }
    /** BACK on the number list: before anything is recorded, cancel; for a kicker, record the kick without one. */
    function backed() {
        if (step.equals("kicker")) { picked(null); return; }
        WatchUi.popView(WatchUi.SLIDE_DOWN);
    }
    function kicked(isMade) { made = isMade; step = "kicker"; numberMenu(made ? "Kicked by" : "Missed by", self); }
}

/** Back to the match screen; after a score in extra time, first offer full time (golden try). */
function afterScore() {
    var s = ref();
    if (s.golden != null) {
        var who = teamShort(s.fx[s.golden]); s.golden = null;
        switchConfirm("Golden try: " + who + " scored first in extra time. Full time?", :golden);
    } else { WatchUi.popView(WatchUi.SLIDE_DOWN); }
}

/** Shirt numbers with the player's name from the team sheet. Players on the pitch come first (for the player coming on:
    those off the pitch first); the others follow, marked, as the other watches grey them out. */
function numberMenu(title, flow) {
    var s = ref(); var side = flow.side;
    var nums = []; var sh = s.sheetOf(side);
    if (sh.size() > 0) { for (var i = 0; i < sh.size(); i += 1) { nums.add(sh[i][0]); } }
    else { var n = s.m["fmt"].equals("7s") ? 12 : 23; for (var i = 1; i <= n; i += 1) { nums.add(i); } }
    var on = s.onPitch(side);
    var bench = (flow instanceof SubFlow) && flow.step.equals("on");
    var menu = new WatchUi.Menu2({ :title => title });
    menu.addItem(new WatchUi.MenuItem("No number", null, -1, {}));
    for (var pass = 0; pass < 2; pass += 1) {
        for (var i = 0; i < nums.size(); i += 1) {
            var here = on.indexOf(nums[i]) >= 0;
            if ((pass == 0) != (bench ? !here : here)) { continue; }
            var nm = s.nameOf(side, nums[i]);
            var note = pass == 0 ? nm : (nm != null ? nm + ", " : "") + (here ? "on pitch" : "off");
            menu.addItem(new WatchUi.MenuItem(nums[i].toString(), note, nums[i], {}));
        }
    }
    WatchUi.switchToView(menu, new NumberDelegate(flow), WatchUi.SLIDE_LEFT);
}

class NumberDelegate extends WatchUi.Menu2InputDelegate {
    hidden var flow;
    function initialize(f) { Menu2InputDelegate.initialize(); flow = f; }
    function onSelect(item) { var n = item.getId(); flow.picked(n < 0 ? null : n); }
    function onBack() { flow.backed(); }
}

// ---------- Kick at goal: shot clock, made or missed ----------
function kickView(flow) {
    var v = new KickView(flow);
    WatchUi.switchToView(v, new KickDelegate(v), WatchUi.SLIDE_LEFT);
}

class KickView extends WatchUi.View {
    var flow; hidden var endsAt; hidden var buzzed = false;
    function initialize(f) {
        View.initialize(); flow = f;
        var r = ref().rules();
        var secs = f.kind.equals("conversion") ? r["conversionSeconds"] : r["penaltyKickSeconds"];
        if (secs == null) { secs = 60; }
        endsAt = ref().nowMs() + secs.toLong() * 1000l;
    }
    function onUpdate(dc) {
        var s = ref(); var w = dc.getWidth(); var h = dc.getHeight();
        var C = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;
        var left = endsAt - s.nowMs();
        if (left <= 0 && !buzzed) { buzzed = true; s.buzz(2); }
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK); dc.clear();
        dc.drawText(w / 2, h * 0.18, Graphics.FONT_XTINY, (flow.kind.equals("conversion") ? "CONVERSION " : "PENALTY KICK ") + teamShort(s.fx[flow.side]), C);
        dc.setColor(left <= 0 ? Graphics.COLOR_RED : Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.40, Graphics.FONT_NUMBER_MEDIUM, mmss(left > 0 ? left : 0), C);
        dc.setColor(Graphics.COLOR_GREEN, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.64, Graphics.FONT_SMALL, "START  Made", C);
        dc.setColor(Graphics.COLOR_RED, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, h * 0.78, Graphics.FONT_SMALL, "DOWN  Missed", C);
    }
}

class KickDelegate extends WatchUi.BehaviorDelegate {
    hidden var v;
    function initialize(view) { BehaviorDelegate.initialize(); v = view; }
    function onSelect() { v.flow.kicked(true); return true; }
    function onNextPage() { v.flow.kicked(false); return true; }
    function onPreviousPage() { return true; }
    function onTap(evt) { v.flow.kicked(evt.getCoordinates()[1] < System.getDeviceSettings().screenHeight * 0.71); return true; }
    /** BACK: no kick taken (nothing recorded). After a try in extra time, still offer full time. */
    function onBack() {
        if (v.flow.kind.equals("conversion")) { ref().noConversion(v.flow.side); }
        afterScore(); return true;
    }
}

// ---------- Match menu (BACK) ----------
function showMatchMenu() {
    var s = ref(); var p = s.m["period"];
    var menu = new WatchUi.Menu2({ :title => s.periodLabel() });
    if (!s.ended() && !s.m["lock"]) {
        if (!s.started()) {
            menu.addItem(new WatchUi.MenuItem("Kick off", null, :kickoff, {}));
            menu.addItem(new WatchUi.MenuItem("Laws: " + s.m["fmt"], "Tap to switch 15s / 7s", :format, {}));
            menu.addItem(new WatchUi.MenuItem("Half: " + s.halfMinutes() + " min", "Tap to change", :half, {}));
            menu.addItem(new WatchUi.MenuItem(s.recordActivity ? "Activity: recorded" : "Activity: off", s.recordActivity ? "Saved to Garmin Connect" : "Tap to record it", :activity, {}));
            var cards = s.rules()["cards"];
            if (cards["yellow"] != null) { menu.addItem(new WatchUi.MenuItem("Sin bin: " + s.cardMinutes("yellow") + " min", "Tap to change", :yc, {})); }
            if (cards["red20"] != null) { menu.addItem(new WatchUi.MenuItem("20-min red: " + s.cardMinutes("red20") + " min", "Tap to change", :r20, {})); }
            menu.addItem(new WatchUi.MenuItem(teamShort(s.fx["home"]) + " colour", s.colourName("home"), :hcol, {}));
            menu.addItem(new WatchUi.MenuItem(teamShort(s.fx["away"]) + " colour", s.colourName("away"), :acol, {}));
            if (s.isQuick()) { menu.addItem(new WatchUi.MenuItem("Delete match", "Not kicked off yet", :delq, {})); }
        } else if (s.between()) {
            if (p < s.periods()) { menu.addItem(new WatchUi.MenuItem("Start " + s.name(p + 1), null, :next, {})); }
            else {
                menu.addItem(new WatchUi.MenuItem("Full time", "End the match", :fulltime, {}));
                if (s.extraAllowed()) { menu.addItem(new WatchUi.MenuItem("Extra time", s.name(p + 1), :next, {})); }
            }
        } else {
            menu.addItem(new WatchUi.MenuItem("End " + s.name(p), null, :endhalf, {}));
        }
        var bb = s.bins();
        for (var i = 0; i < bb.size(); i += 1) {
            var x = bb[i];
            if (x[3] > 0) { continue; }
            var tag = x[2].equals("yellow") ? "YC" : (x[2].equals("red20") ? "20R" : "RC");
            menu.addItem(new WatchUi.MenuItem("Back on: " + teamShort(s.fx[x[0]]) + (x[1] != null ? " " + x[1] : ""),
                tag + " time served", "b" + x[4], {}));
        }
        var t = s.temps();
        for (var i = 0; i < t.size(); i += 1) {
            var x = t[i];
            menu.addItem(new WatchUi.MenuItem("Back on: " + teamShort(s.fx[x[0]]) + (x[1] != null ? " " + x[1] : ""),
                (x[3].equals("hia") ? "HIA" : "Blood") + (x[2] != null ? ", " + x[2] + " off" : ""), x[5], {}));
            menu.addItem(new WatchUi.MenuItem("Stays off: " + teamShort(s.fx[x[0]]) + (x[1] != null ? " " + x[1] : ""),
                "Clear the timer", "x" + x[5], {}));
        }
        if (s.canUndo()) { menu.addItem(new WatchUi.MenuItem("Undo last", undoLabel(s), :undo, {})); }
    } else if (s.ended() && s.m["sub"] == 0 && !s.m["lock"]) {
        menu.addItem(new WatchUi.MenuItem(s.isQuick() ? "Save result" : "Submit match", s.isQuick() ? "Uploads once paired" : "Send the report", :submit, {}));
    }
    if (s.started()) { menu.addItem(new WatchUi.MenuItem("Match log", "What's recorded", :log, {})); }
    menu.addItem(new WatchUi.MenuItem(s.countDown ? "Clock: counts down" : "Clock: counts up", "Tap to switch", :count, {}));
    menu.addItem(new WatchUi.MenuItem("Leave match", "It stays saved", :leave, {}));
    WatchUi.pushView(menu, new MatchMenuDelegate(), WatchUi.SLIDE_UP);
}

function undoLabel(s) {
    var u = s.lastLive(); if (u == null) { return null; }
    if (u[1].equals("sub")) {
        var k = u[3] != null && u[3].equals("return") ? "back on" : "sub";
        return k + " " + teamShort(s.fx[u[2]]) + (u[4] != null ? " " + u[4] : "") + (u[8] != null ? ">" + u[8] : "");
    }
    var what = u[1].equals("card") ? "card" : (u[1].equals("score") ? u[3] : "missed kick");
    return what + " " + teamShort(s.fx[u[2]]) + (u[4] != null ? " " + u[4] : "");
}

class MatchMenuDelegate extends WatchUi.Menu2InputDelegate {
    function initialize() { Menu2InputDelegate.initialize(); }
    function onSelect(item) {
        var id = item.getId(); var s = ref();
        if (id == :kickoff) { s.startPeriod(); WatchUi.popView(WatchUi.SLIDE_DOWN); }
        else if (id == :format) { s.setFormat(s.m["fmt"].equals("15s") ? "7s" : "15s"); WatchUi.popView(WatchUi.SLIDE_IMMEDIATE); showMatchMenu(); }
        else if (id == :half) { halfMenu(); }
        else if (id == :hcol || id == :acol) { colourMenu(id == :hcol ? "home" : "away"); }
        else if (id == :delq) {
            var menu = new WatchUi.Menu2({ :title => "Delete this match?" });
            menu.addItem(new WatchUi.MenuItem("Yes, delete", null, :yes, {}));
            menu.addItem(new WatchUi.MenuItem("No", null, :no, {}));
            WatchUi.switchToView(menu, new DeleteDelegate(), WatchUi.SLIDE_LEFT);
        }
        else if (id == :activity) { s.setRecordActivity(!s.recordActivity); WatchUi.popView(WatchUi.SLIDE_IMMEDIATE); showMatchMenu(); }
        else if (id == :next) { s.startPeriod(); WatchUi.popView(WatchUi.SLIDE_DOWN); }
        else if (id == :endhalf) { switchConfirm("End " + s.name(s.m["period"]) + "?", :endhalf); }
        else if (id == :fulltime) { switchConfirm("Full time?", :fulltime); }
        else if (id == :undo) { s.undoLast(); WatchUi.popView(WatchUi.SLIDE_DOWN); }
        else if (id instanceof Lang.String) {
            // "b" + id: sin bin over, back on; the id of an HIA or blood replacement: back on; "x" + id: stays off
            if (id.substring(0, 1).equals("b")) { s.binBackOn(id.substring(1, id.length())); WatchUi.popView(WatchUi.SLIDE_DOWN); return; }
            var stays = id.substring(0, 1).equals("x");
            var t = s.temps();
            for (var i = 0; i < t.size(); i += 1) {
                if (stays && ("x" + t[i][5]).equals(id)) { s.staysOff(t[i][5]); }
                else if (!stays && t[i][5].equals(id)) { s.backOn(t[i]); }
            }
            WatchUi.popView(WatchUi.SLIDE_DOWN);
        }
        else if (id == :yc || id == :r20) { cardMinutesMenu(id == :yc ? "yellow" : "red20"); }
        else if (id == :log) { logMenu(); }
        else if (id == :submit) { switchConfirm("Submit the match report?", :submit); }
        else if (id == :count) { s.setCountDown(!s.countDown); WatchUi.popView(WatchUi.SLIDE_DOWN); }
        else if (id == :leave) {
            s.close();
            WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);   // the menu
            WatchUi.popView(WatchUi.SLIDE_RIGHT);       // the match screen, back to Home
        }
    }
}

class DeleteDelegate extends WatchUi.Menu2InputDelegate {
    function initialize() { Menu2InputDelegate.initialize(); }
    function onSelect(item) {
        if (item.getId() == :yes) {
            ref().deleteQuick();
            WatchUi.popView(WatchUi.SLIDE_IMMEDIATE);   // this menu
            WatchUi.popView(WatchUi.SLIDE_RIGHT);       // the match screen
        } else { WatchUi.popView(WatchUi.SLIDE_DOWN); }
    }
}

function cardMinutesMenu(colour) {
    var menu = new WatchUi.Menu2({ :title => colour.equals("yellow") ? "Sin bin" : "20-min red" });
    var opts = colour.equals("yellow") ? [2, 3, 5, 7, 10] : [10, 15, 20];
    for (var i = 0; i < opts.size(); i += 1) { menu.addItem(new WatchUi.MenuItem(opts[i] + " min", null, opts[i], {})); }
    WatchUi.switchToView(menu, new CardMinutesDelegate(colour), WatchUi.SLIDE_LEFT);
}
class CardMinutesDelegate extends WatchUi.Menu2InputDelegate {
    hidden var colour;
    function initialize(c) { Menu2InputDelegate.initialize(); colour = c; }
    function onSelect(item) { ref().setCardMinutes(colour, item.getId()); WatchUi.popView(WatchUi.SLIDE_DOWN); }
}

/** Everything recorded so far, newest first (read only; Undo is in the match menu). */
function logMenu() {
    var s = ref(); var l = s.log();
    var menu = new WatchUi.Menu2({ :title => "Match log  " + s.points("home") + "-" + s.points("away") });
    if (l.size() == 0) { menu.addItem(new WatchUi.MenuItem("Nothing yet", null, :none, {})); }
    for (var i = 0; i < l.size() && i < 60; i += 1) { menu.addItem(new WatchUi.MenuItem(l[i][1], l[i][0] + "'", i, {})); }
    WatchUi.switchToView(menu, new LogDelegate(), WatchUi.SLIDE_LEFT);
}
class LogDelegate extends WatchUi.Menu2InputDelegate {
    function initialize() { Menu2InputDelegate.initialize(); }
    function onSelect(item) { WatchUi.popView(WatchUi.SLIDE_DOWN); }
}

function colourMenu(side) {
    var menu = new WatchUi.Menu2({ :title => side.equals("home") ? "Home colour" : "Away colour" });
    for (var i = 0; i < Store.COLOURS.size(); i += 1) { menu.addItem(new WatchUi.MenuItem(Store.COLOURS[i][0], null, i, {})); }
    WatchUi.switchToView(menu, new ColourDelegate(side), WatchUi.SLIDE_LEFT);
}
class ColourDelegate extends WatchUi.Menu2InputDelegate {
    hidden var side;
    function initialize(sd) { Menu2InputDelegate.initialize(); side = sd; }
    function onSelect(item) { ref().setColour(side, item.getId()); WatchUi.popView(WatchUi.SLIDE_DOWN); }
}

function halfMenu() {
    var menu = new WatchUi.Menu2({ :title => "Half length" });
    var opts = [5, 7, 10, 12, 15, 20, 25, 30, 35, 40];
    for (var i = 0; i < opts.size(); i += 1) { menu.addItem(new WatchUi.MenuItem(opts[i] + " min", null, opts[i], {})); }
    WatchUi.switchToView(menu, new HalfDelegate(), WatchUi.SLIDE_LEFT);
}
class HalfDelegate extends WatchUi.Menu2InputDelegate {
    function initialize() { Menu2InputDelegate.initialize(); }
    function onSelect(item) { ref().setHalf(item.getId()); WatchUi.popView(WatchUi.SLIDE_DOWN); }
}

// ---------- Are you sure? ----------
/** Ask from the match screen (pushes on top of it). */
function confirm(question, action) {
    WatchUi.pushView(new WatchUi.Confirmation(question), new ConfirmDelegate(action), WatchUi.SLIDE_UP);
}
/** Ask from a menu (replaces the menu, so "Yes" lands back on the match screen). */
function switchConfirm(question, action) {
    WatchUi.switchToView(new WatchUi.Confirmation(question), new ConfirmDelegate(action), WatchUi.SLIDE_LEFT);
}
class ConfirmDelegate extends WatchUi.ConfirmationDelegate {
    hidden var action;
    function initialize(a) { ConfirmationDelegate.initialize(); action = a; }
    function onResponse(response) {
        if (response != WatchUi.CONFIRM_YES) { return true; }
        var s = ref();
        if (action == :endhalf) { s.endPeriod(); }
        else if (action == :fulltime) { s.endMatch(); }
        else if (action == :golden) { if (!s.between()) { s.endPeriod(); } s.endMatch(); }
        else if (action == :submit) { s.submit(); }

        WatchUi.requestUpdate();
        return true;
    }
}
