// The match on the wrist: the same rules as the Apple and Wear OS watch apps (clock, halves, scores, cards, sin bins,
// undo), saved to the watch after every tap and uploaded through the phone's Garmin Connect app when it can.
// The server ignores anything it already has, so sending again is always safe.
//
// Saved on the watch (Application.Storage):
//   token, official, deviceId          pairing
//   fixtures, presets                  the referee's matches (small list from /api/watch/fixtures)
//   m<id>                              one match: clock, period, setup, upload position, undo list, the fixture
//   e<id>_<seq>                        each event, exactly as the server takes it
//   work                               ids of matches with something still to upload
//   q                                  unscheduled matches (negative ids: minus the start time in seconds)
using Toybox.Application;
using Toybox.Communications;
using Toybox.Lang;
using Toybox.Math;
using Toybox.System;
using Toybox.Time;
using Toybox.Time.Gregorian;
using Toybox.Attention;
using Toybox.WatchUi;
using Toybox.ActivityRecording;
using Toybox.ActivityMonitor;
using Toybox.Activity;
using Toybox.Position;
using Toybox.Sensor;

class Store {
    var token = null;
    var official = "";
    var deviceId = "";
    var fixtures = [];
    var presets = null;
    var msg = "";              // the last problem, shown on screen
    var online = true;

    // The open match
    var fid = null;
    var fx = null;             // its fixture
    var m = null;              // its saved state

    var countDown = false;
    var onPaired = null;       // called once a pairing code is accepted
    var golden = null;         // the team that scored first in extra time: the match screen offers full time (golden try)
    hidden var busy = false;
    hidden var ctx = null;     // what the request in flight was for
    hidden var t0s = 0;
    hidden var t0ms = 0;
    hidden var ticks = 0;
    hidden var rec = null;     // the activity being recorded (saved to Garmin Connect at full time)
    var recordActivity = true; // Match menu: a Garmin can't run its own activity next to this app, so this app records it

    function initialize() {
        t0s = Time.now().value();
        t0ms = System.getTimer();
        Math.srand(t0ms + t0s);
        token = get("token");
        official = orElse(get("official"), "");
        deviceId = get("deviceId");
        if (deviceId == null) { deviceId = "garmin-" + hex8().substring(0, 8); put("deviceId", deviceId); }
        fixtures = orElse(get("fixtures"), []);
        presets = get("presets");
        countDown = get("countDown") == true;
        recordActivity = get("recordActivity") != false;
        purgeQuick();
    }

    // ---------- Small helpers ----------
    function get(k) { return Application.Storage.getValue(k); }
    function put(k, v) { Application.Storage.setValue(k, v); }
    function del(k) { Application.Storage.deleteValue(k); }
    function orElse(v, d) { return v == null ? d : v; }
    function server() {
        var s = null;
        try { s = Application.Properties.getValue("server"); } catch (e) { s = null; }
        if (s == null || s.length() < 8) { s = "https://app.sport101.ae/"; }
        // .equals, not != : in Monkey C, == and != on strings compare objects, not text.
        if (!s.substring(s.length() - 1, s.length()).equals("/")) { s = s + "/"; }
        return s;
    }
    function hex8() { return (Math.rand() & 0x7fffffff).format("%08x"); }
    function newId() { return "g" + hex8() + hex8() + hex8() + hex8().substring(0, 7); }
    /** Milliseconds since 1970, steady while the app runs. */
    function nowMs() { return t0s.toLong() * 1000l + (System.getTimer() - t0ms).toLong(); }
    function iso() {
        var i = Gregorian.utcInfo(Time.now(), Time.FORMAT_SHORT);
        return Lang.format("$1$-$2$-$3$T$4$:$5$:$6$Z", [i.year, i.month.format("%02d"), i.day.format("%02d"),
            i.hour.format("%02d"), i.min.format("%02d"), i.sec.format("%02d")]);
    }
    function buzz(n) {
        if (Attention has :vibrate) {
            var p = [];
            for (var i = 0; i < n && i < 4; i += 1) { p.add(new Attention.VibeProfile(100, 350)); p.add(new Attention.VibeProfile(0, 200)); }
            Attention.vibrate(p);
        }
    }
    function click() { if (Attention has :vibrate) { Attention.vibrate([new Attention.VibeProfile(60, 80)]); } }
    function setCountDown(v) { countDown = v; put("countDown", v); }
    function setRecordActivity(v) { recordActivity = v; put("recordActivity", v); }

    // ---------- The referee's fitness: an activity in Garmin Connect, and a summary for the referee page ----------
    function startFitness() {
        var info = ActivityMonitor.getInfo();
        m["fk"] = iso(); m["s0"] = info.steps; m["d0"] = info.distance;   // steps and distance (cm) so far today
        m["k0"] = info.calories;                                         // calories so far today
        m["hmin"] = null; m["hmax"] = null; m["hs"] = 0; m["hn"] = 0;
        try { Sensor.setEnabledSensors([Sensor.SENSOR_HEARTRATE]); } catch (e) { }
        if (recordActivity && (Toybox has :ActivityRecording) && rec == null) {
            try {
                Position.enableLocationEvents(Position.LOCATION_CONTINUOUS, method(:onPosition));
                rec = ActivityRecording.createSession({ :name => "Rugby referee", :sport => ActivityRecording.SPORT_GENERIC, :subSport => ActivityRecording.SUB_SPORT_GENERIC });
                rec.start();
            } catch (e) { rec = null; }
        }
    }
    function onPosition(info) { }
    /** Once a second during the match: heart rate low / high / average. */
    function sampleHeart() {
        var a = Activity.getActivityInfo();
        if (a == null || a.currentHeartRate == null) { return; }
        var hr = a.currentHeartRate;
        if (hr < 35 || hr > 230) { return; }
        if (m["hmin"] == null || hr < m["hmin"]) { m["hmin"] = hr; }
        if (m["hmax"] == null || hr > m["hmax"]) { m["hmax"] = hr; }
        m["hs"] = m["hs"] + hr; m["hn"] = m["hn"] + 1;
    }
    function endFitness() {
        if (m["fk"] == null) { return; }
        var info = ActivityMonitor.getInfo();
        var steps = (m["s0"] != null && info.steps >= m["s0"]) ? info.steps - m["s0"] : null;   // the day's count restarts at midnight
        var dist = null;
        var a = Activity.getActivityInfo();
        if (rec != null && a != null && a.elapsedDistance != null && a.elapsedDistance > 0) { dist = a.elapsedDistance.toNumber(); }   // GPS, metres
        else if (m["d0"] != null && info.distance >= m["d0"]) { dist = (info.distance - m["d0"]) / 100; }                            // from steps, cm
        var kcal = null;
        if (rec != null && a != null && a.calories != null && a.calories > 0) { kcal = a.calories; }
        else if (m["k0"] != null && info.calories != null && info.calories >= m["k0"]) { kcal = info.calories - m["k0"]; }
        m["fe"] = iso(); m["steps"] = steps; m["dist"] = dist; m["gps"] = rec != null; m["kcal"] = kcal;
        if (rec != null) {
            try { rec.stop(); rec.save(); } catch (e) { }
            rec = null;
            try { Position.enableLocationEvents(Position.LOCATION_DISABLE, method(:onPosition)); } catch (e) { }
        }
        saveMeta();
    }

    // ---------- Pairing and the match list ----------
    function isPaired() { return token != null; }

    function pair(code) {
        if (busy) { return; }
        busy = true; msg = "Pairing...";
        ctx = { "what" => "pair" };
        Communications.makeWebRequest(server() + "api/pair/claim", { "code" => code },
            { :method => Communications.HTTP_REQUEST_METHOD_POST,
              :headers => { "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON },
              :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON }, method(:onResponse));
    }

    function refresh() {
        if (busy || token == null) { return; }
        busy = true; msg = "Loading matches...";
        ctx = { "what" => "list" };
        Communications.makeWebRequest(server() + "api/watch/fixtures", null,
            { :method => Communications.HTTP_REQUEST_METHOD_GET,
              :headers => { "Authorization" => "Bearer " + token },
              :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON }, method(:onResponse));
    }

    function unpair() { token = null; del("token"); official = ""; del("official"); fixtures = []; del("fixtures"); }

    // ---------- Opening a match ----------
    function open(f) {
        fid = f["id"];
        fx = f;
        m = get("m" + fid);
        // A different match under the same number (a test match deleted and made again): the server once accepted this
        // match's events, yet lists it as not started. Start afresh instead of showing the old one. (A match recorded
        // offline and never uploaded has nothing accepted yet, so it is kept.)
        if (m != null && "scheduled".equals(f["status"]) && m["ok"] != null && m["ok"] > 0) {
            for (var i = 0; i < m["seq"]; i += 1) { del("e" + fid + "_" + i); }
            del("m" + fid); dropWork(fid); m = null;
        }
        if (m == null) {
            var r = f["rules"];
            m = { "seq" => 0, "period" => 0, "run" => false, "acc" => 0, "since" => 0l, "lens" => [], "end" => false,
                  "sent" => 0, "ok" => 0, "sub" => 0, "lock" => false, "alert" => [], "ud" => [],
                  "fmt" => orElse(r["format"], "15s"), "half" => r["periodMinutes"], "fx" => f };
        } else if (m["fx"] != null) {
            fx = m["fx"];
        }
        // The fixture's latest details (e.g. which device records it) without losing the match.
        m["fx"] = f; fx = f;
        // The referee's jersey colours for this match win over the admin's
        if (m["hc"] != null) { fx["home"]["colour"] = m["hc"]; }
        if (m["ac"] != null) { fx["away"]["colour"] = m["ac"]; }
        if (f["recorder"] != null && !f["recorder"].equals("") && !f["recorder"].equals(deviceId)) { m["lock"] = true; }
        saveMeta();
    }
    function close() { saveMeta(); fid = null; fx = null; m = null; }
    function saveMeta() { if (m != null) { put("m" + fid, m); } }
    function hasMatch(id) { return get("m" + id) != null; }

    // ---------- Unscheduled matches ----------
    // No fixture: teams are named after their jersey colours, players are shirt numbers only. Works before pairing;
    // uploads after full time once paired (POST /api/quick-matches). Kept on the watch for 30 days.
    static const COLOURS = [["Red", "RED", "#d32f2f"], ["Blue", "BLU", "#1e5bd6"], ["Green", "GRN", "#2e7d32"], ["Yellow", "YEL", "#fbc02d"],
        ["Black", "BLK", "#212121"], ["White", "WHT", "#fafafa"], ["Orange", "ORG", "#ef6c00"], ["Navy", "NAV", "#1b2a4a"],
        ["Sky blue", "SKY", "#4fc3f7"], ["Purple", "PUR", "#6a1b9a"], ["Maroon", "MAR", "#7b1f2b"], ["Gold", "GLD", "#c9a227"]];
    function isQuick() { return fid != null && fid < 0; }
    function quickIds() { return orElse(get("q"), []); }
    function newQuick() {
        var id = -Time.now().value();
        while (get("m" + id) != null) { id -= 1; }
        fid = id;
        fx = { "id" => id, "kickoff" => iso(), "status" => "scheduled", "recorder" => "", "quick" => true, "rules" => builtIn("15s"),
               "home" => team(COLOURS[0]), "away" => team(COLOURS[1]) };
        m = { "seq" => 0, "period" => 0, "run" => false, "acc" => 0, "since" => 0l, "lens" => [], "end" => false,
              "sent" => 0, "ok" => 0, "sub" => 0, "lock" => false, "alert" => [], "ud" => [],
              "fmt" => "15s", "half" => 40, "fx" => fx, "started" => iso() };
        var q = quickIds(); q.add(id); put("q", q);
        saveMeta();
    }
    function openQuick(id) {
        var x = get("m" + id); if (x == null) { return false; }
        fid = id; m = x; fx = x["fx"];
        return true;
    }
    /** Not kicked off yet: the referee can take it off the list. */
    function deleteQuick() {
        var id = fid;
        for (var s = 0; s < m["seq"]; s += 1) { del("e" + id + "_" + s); }
        del("m" + id);
        var q = quickIds(); q.remove(id); put("q", q);
        fid = null; fx = null; m = null;
    }
    hidden function team(c) { return { "name" => c[0], "short" => c[1], "colour" => c[2] }; }
    /** side: "home" or "away"; i: index into COLOURS. */
    function setColour(side, i) {
        if (isQuick()) { fx[side] = team(COLOURS[i]); }    // unscheduled: teams are named after their colours
        else { fx[side]["colour"] = COLOURS[i][2]; m[side.equals("home") ? "hc" : "ac"] = COLOURS[i][2]; }
        m["fx"] = fx; saveMeta();
    }
    function colourName(side) {
        var hex = fx[side]["colour"];
        for (var i = 0; i < COLOURS.size(); i += 1) { if (hex != null && COLOURS[i][2].equals(hex)) { return COLOURS[i][0]; } }
        return hex == null || hex.equals("") ? "not set" : "club colour";
    }
    /** Uploaded, or older than 30 days: off the watch. */
    hidden function purgeQuick() {
        var q = quickIds(); var keep = []; var cutoff = Time.now().value() - 30 * 86400;
        for (var i = 0; i < q.size(); i += 1) {
            var id = q[i]; var x = get("m" + id);
            if (x != null && x["sub"] != 2 && -id > cutoff) { keep.add(id); continue; }
            if (x != null) { for (var s = 0; s < x["seq"]; s += 1) { del("e" + id + "_" + s); } }
            del("m" + id);
        }
        put("q", keep);
    }
    /** The laws without the server (before pairing): the same as the server's 15s and 7s presets. */
    function builtIn(f) {
        var sevens = f.equals("7s");
        var cards = sevens
            ? { "yellow" => { "label" => "Yellow card", "minutes" => 2 }, "red" => { "label" => "Red card", "minutes" => null } }
            : { "yellow" => { "label" => "Yellow card", "minutes" => 10 }, "red20" => { "label" => "20-minute red", "minutes" => 20 }, "red" => { "label" => "Red card", "minutes" => null } };
        return { "format" => f, "periods" => 2, "periodMinutes" => sevens ? 7 : 40, "conversionSeconds" => sevens ? 30 : 90,
                 "penaltyKickSeconds" => sevens ? 30 : 60, "extraTimeMinutes" => sevens ? 5 : 10, "hiaMinutes" => 12, "bloodMinutes" => 15,
                 "scoring" => { "try" => 5, "conversion" => 2, "penalty_goal" => 3, "drop_goal" => 3, "penalty_try" => 7 }, "cards" => cards };
    }

    // ---------- Laws ----------
    function rules() {
        var r = fx["rules"];
        var f = m["fmt"];
        if (r["format"] != null && !f.equals(r["format"])) { r = (presets != null && presets[f] != null) ? presets[f] : builtIn(f); }
        return r;
    }
    function periods() { return orElse(rules()["periods"], 2); }
    function halfMinutes() { return m["half"] != null ? m["half"] : orElse(rules()["periodMinutes"], 40); }
    function isExtra(p) { return p > periods(); }
    // Extra time only in a knockout match level at full time; pool and league matches can be drawn.
    // A fixture from an older server (no "ko") keeps the old behaviour when level.
    function extraAllowed() {
        var p = m["period"];
        if (!isExtra(p + 1)) { return true; }
        if (fx["ko"] != null && fx["ko"] == false) { return false; }
        return p > periods() || points("home") == points("away");
    }
    function periodMinutesOf(p) { return isExtra(p) ? orElse(rules()["extraTimeMinutes"], 10) : halfMinutes(); }
    function periodMs() { var p = m["period"]; return periodMinutesOf(p < 1 ? 1 : p) * 60000; }
    function setFormat(f) {
        m["fmt"] = f;
        if (isQuick()) { fx["rules"] = (presets != null && presets[f] != null) ? presets[f] : builtIn(f); m["fx"] = fx; }
        var r = rules();
        m["half"] = orElse(r["periodMinutes"], f.equals("7s") ? 7 : 40);
        m["yc"] = null; m["r20"] = null;
        saveMeta();
    }
    function setHalf(n) { m["half"] = n; saveMeta(); }
    /** Sin bin / 20-minute red minutes: the referee's choice for this match (youth rugby), else the competition's. */
    function cardMinutes(colour) {
        var o = colour.equals("yellow") ? m["yc"] : (colour.equals("red20") ? m["r20"] : null);
        if (o != null) { return o; }
        var c = rules()["cards"][colour];
        return c == null ? null : c["minutes"];
    }
    function setCardMinutes(colour, n) { m[colour.equals("yellow") ? "yc" : "r20"] = n; saveMeta(); }

    // ---------- Clock ----------
    function clockMs() {
        var acc = m["acc"].toLong();
        if (m["run"]) { var d = nowMs() - m["since"]; if (d < 0) { d = 0l; } acc += d; }
        return acc;
    }
    function cumBefore(p) {
        var t = 0l; var lens = m["lens"];
        for (var i = 0; i < p - 1 && i < lens.size(); i += 1) { t += lens[i].toLong(); }
        return t;
    }
    function cumNow() { return cumBefore(m["period"]) + clockMs(); }
    function started() { return m["period"] > 0; }
    function between() { return m["period"] > 0 && !m["run"] && m["lens"].size() >= m["period"]; }
    function timeOff() { return m["period"] > 0 && !m["run"] && !between(); }
    function ended() { return m["end"]; }

    function startPeriod() {
        if (m["period"] == 0) {
            startFitness();
            var d = { "format" => m["fmt"], "periodMinutes" => halfMinutes() };
            if (m["yc"] != null) { d["yellowMinutes"] = m["yc"]; }
            if (m["r20"] != null) { d["red20Minutes"] = m["r20"]; }
            var c = fx["home"]["colour"]; if (c != null && !c.equals("")) { d["homeColour"] = c; }
            c = fx["away"]["colour"]; if (c != null && !c.equals("")) { d["awayColour"] = c; }
            record("setup", null, null, d);
        }
        m["period"] = m["period"] + 1; m["acc"] = 0; m["run"] = true; m["since"] = nowMs();
        record("period_start", null, null, {});
        buzz(1);
    }
    function toggleClock() {
        if (m["run"]) {
            m["acc"] = clockMs().toNumber(); m["run"] = false;
            record("clock_pause", null, null, {});
        } else {
            m["since"] = nowMs(); m["run"] = true;
            record("clock_resume", null, null, {});
        }
        click();
    }
    function endPeriod() {
        if (m["run"]) { m["acc"] = clockMs().toNumber(); m["run"] = false; }
        m["lens"].add(m["acc"]);
        record("period_end", null, null, {});
        buzz(1);
    }
    function endMatch() { record("match_end", null, null, {}); m["end"] = true; saveMeta(); buzz(2); }

    // ---------- Recording ----------
    function record(type, team, player, data) {
        var p = m["period"]; if (p < 1) { p = 1; }
        var e = { "id" => newId(), "fixtureId" => fid, "seq" => m["seq"], "type" => type, "period" => p,
                  "clockMs" => clockMs().toNumber(), "at" => iso(), "deviceId" => deviceId, "data" => data };
        if (team != null) { e["team"] = team; }
        if (player != null) { e["player"] = player; }
        put("e" + fid + "_" + m["seq"], e);
        m["seq"] = m["seq"] + 1;
        var quick = fid < 0;
        if (type.equals("score") || type.equals("card") || type.equals("conversion_missed") || type.equals("penalty_missed")) {
            var k = data["kind"] != null ? data["kind"] : (data["colour"] != null ? data["colour"] : "");
            m["ud"].add([e["id"], type, team, k, player, p, e["clockMs"], false]);
        } else if (type.equals("sub")) {
            // [id, "sub", team, kind, off, period, clock, voided, on, real time (ms), the replacement a return ends]
            m["ud"].add([e["id"], type, team, data["kind"], data["off"], p, e["clockMs"], false, data["on"], nowMs(), data["ref"]]);
        }
        saveMeta();
        if (!quick) { addWork(fid); sync(); }     // unscheduled: the whole match goes up at once, after full time
        return e;
    }
    // A score in extra time ends the match (golden try). After a try, the conversion is taken first:
    // the offer comes after the conversion, made or missed (or not taken).
    function score(kind, team, player) {
        record("score", team, player, { "kind" => kind }); click();
        if (isExtra(m["period"]) && !kind.equals("try")) { golden = team; buzz(2); }
    }
    function kickMissed(kind, team, player) {
        record(kind.equals("conversion") ? "conversion_missed" : "penalty_missed", team, player, {}); click();
        if (kind.equals("conversion") && isExtra(m["period"])) { golden = team; buzz(2); }
    }
    /** A try in extra time whose conversion wasn't taken. */
    function noConversion(team) { if (isExtra(m["period"])) { golden = team; buzz(2); } }
    function card(colour, team, player) { record("card", team, player, { "colour" => colour }); click(); }
    // ---------- Replacements ----------
    /** kind: tactical | injury | hia | blood. off / on: shirt numbers (null: not known). */
    function sub(kind, team, off, on) {
        var d = { "kind" => kind };
        if (off != null) { d["off"] = off; }
        if (on != null) { d["on"] = on; }
        record("sub", team, null, d); click();
    }
    /** The player replaced for an HIA or blood comes back on. t: an entry of temps(). */
    function backOn(t) {
        var d = { "kind" => "return", "ref" => t[5] };
        if (t[2] != null) { d["off"] = t[2]; }     // the replacement goes off
        if (t[1] != null) { d["on"] = t[1]; }      // the original player comes back
        record("sub", t[0], null, d); click();
    }
    /** Open HIA (real time) and blood (match time) replacements: [team, off, on, kind, ms left, id].
     *  Shown until the player is back on, or 2 minutes after time is up. */
    function temps() {
        var out = []; var u = m["ud"]; var r = rules();
        var hia = orElse(r["hiaMinutes"], 12).toLong() * 60000l, blood = orElse(r["bloodMinutes"], 15).toLong() * 60000l;
        var now = cumNow(), real = nowMs();
        for (var i = 0; i < u.size(); i += 1) {
            var x = u[i];
            if (x[7] || !x[1].equals("sub") || x[3] == null || !(x[3].equals("hia") || x[3].equals("blood"))) { continue; }
            if (returned(x[0])) { continue; }
            if (m["dis"] != null && m["dis"].indexOf(x[0]) >= 0) { continue; }
            var left = x[3].equals("hia") ? x[9].toLong() + hia - real : cumBefore(x[5]) + x[6].toLong() + blood - now;
            if (left > -120000) { out.add([x[2], x[4], x[8], x[3], left, x[0]]); }
        }
        return out;
    }
    /** Sin bin over: the player is back on. Only clears the line on the watch (as on the other watches); nothing is recorded. */
    function binBackOn(id) { if (m["bon"] == null) { m["bon"] = []; } m["bon"].add(id); saveMeta(); }

    // ---------- Team sheets: names, and who is on the pitch ----------
    /** [[shirt, name, starter], ...] for a team, or [] (unscheduled match, no sheet, or not loaded yet). */
    function sheetOf(team) {
        var sh = m["sh"];
        if (sh == null || !(sh instanceof Lang.Dictionary) || !(sh[team] instanceof Lang.Array)) { return []; }
        return sh[team];
    }
    function nameOf(team, n) {
        var sh = sheetOf(team);
        for (var i = 0; i < sh.size(); i += 1) { if (sh[i][0] == n) { return sh[i][1]; } }
        return null;
    }
    /** Shirt numbers on the pitch: the starters (or 1-15 / 1-7 without a sheet), then replacements, reds and sin bins. */
    function onPitch(team) {
        var on = []; var sh = sheetOf(team);
        if (sh.size() > 0) { for (var i = 0; i < sh.size(); i += 1) { if (sh[i][2] == 1) { on.add(sh[i][0]); } } }
        else { var k = m["fmt"].equals("7s") ? 7 : 15; for (var i = 1; i <= k; i += 1) { on.add(i); } }
        var u = m["ud"];
        for (var i = 0; i < u.size(); i += 1) {
            var x = u[i];
            if (x[7] || x[2] == null || !team.equals(x[2])) { continue; }
            if (x[1].equals("sub")) {
                if (x[4] != null) { on.remove(x[4]); }
                if (x[8] != null && on.indexOf(x[8]) < 0) { on.add(x[8]); }
            } else if (x[1].equals("card") && x[3].equals("red") && x[4] != null) { on.remove(x[4]); }
        }
        var b = bins();
        for (var i = 0; i < b.size(); i += 1) { if (team.equals(b[i][0]) && b[i][1] != null && b[i][3] > 0) { on.remove(b[i][1]); } }
        return on;
    }

    /** HIA / blood: the player stays off. Only clears the timer on the watch; nothing is recorded. */
    function staysOff(id) { if (m["dis"] == null) { m["dis"] = []; } m["dis"].add(id); saveMeta(); }
    /** What was recorded, newest first: [minute, text]. */
    function log() {
        var out = []; var u = m["ud"];
        for (var i = u.size() - 1; i >= 0; i -= 1) {
            var x = u[i]; if (x[7]) { continue; }
            var min = ((cumBefore(x[5]) + x[6].toLong()) / 60000).toNumber() + 1;
            var who = teamShort(fx[x[2]]);
            var t;
            if (x[1].equals("score")) { t = scoreWord(x[3]) + " " + who + (x[4] != null ? " " + x[4] : ""); }
            else if (x[1].equals("card")) { t = (x[3].equals("yellow") ? "Yellow" : (x[3].equals("red20") ? "20-min red" : "Red")) + " " + who + (x[4] != null ? " " + x[4] : ""); }
            else if (x[1].equals("sub")) {
                t = (x[3] != null && x[3].equals("return") ? "Back on " : (x[3] != null ? x[3].toUpper() + " " : "Sub ")) + who
                    + (x[4] != null ? " " + x[4] : "") + (x[8] != null ? ">" + x[8] : "");
            }
            else { t = (x[1].equals("conversion_missed") ? "Conv missed " : "Pen missed ") + who; }
            out.add([min, t]);
        }
        return out;
    }
    hidden function scoreWord(k) {
        if (k.equals("try")) { return "Try"; }
        if (k.equals("conversion")) { return "Conversion"; }
        if (k.equals("penalty_goal")) { return "Penalty goal"; }
        if (k.equals("drop_goal")) { return "Drop goal"; }
        if (k.equals("penalty_try")) { return "Penalty try"; }
        return k;
    }
    hidden function returned(id) {
        var u = m["ud"];
        for (var i = 0; i < u.size(); i += 1) {
            if (!u[i][7] && u[i][1].equals("sub") && u[i].size() > 10 && u[i][10] != null && u[i][10].equals(id)) { return true; }
        }
        return false;
    }

    function canUndo() { return lastLive() != null; }
    function lastLive() {
        var u = m["ud"];
        for (var i = u.size() - 1; i >= 0; i -= 1) { if (!u[i][7]) { return u[i]; } }
        return null;
    }
    function undoLast() {
        var u = lastLive(); if (u == null) { return null; }
        u[7] = true;
        record("void", null, null, { "target" => u[0] });
        buzz(1);
        return u;
    }

    // ---------- What the screen shows ----------
    function points(team) {
        var s = rules()["scoring"]; var t = 0; var u = m["ud"];
        for (var i = 0; i < u.size(); i += 1) {
            if (!u[i][7] && u[i][1].equals("score") && team.equals(u[i][2]) && s[u[i][3]] != null) { t += s[u[i][3]]; }
        }
        return t;
    }
    /** Sin bins and timed cards: [team, player, colour, ms left]. Shown until a minute after time is up. */
    function bins() {
        var out = []; var u = m["ud"]; var cards = rules()["cards"]; var now = cumNow();
        if (m["end"]) { return out; }   // nothing to count down after full time
        for (var i = 0; i < u.size(); i += 1) {
            var x = u[i];
            if (x[7] || !x[1].equals("card")) { continue; }
            if (m["bon"] != null && m["bon"].indexOf(x[0]) >= 0) { continue; }   // "Back on" pressed
            var mins = cards[x[3]] == null ? null : cardMinutes(x[3]);
            if (mins == null) { continue; }
            var left = cumBefore(x[5]) + x[6].toLong() + mins.toLong() * 60000l - now;
            if (left > -60000) { out.add([x[2], x[4], x[3], left, x[0]]); }
        }
        return out;
    }
    function pending() { return m == null ? 0 : m["seq"] - m["sent"]; }
    function periodLabel() {
        var p = m["period"];
        if (m["end"]) { return "Full time"; }
        if (p == 0) { return "Kick-off"; }
        if (between()) { return p >= periods() ? "End of " + name(p) : "Half time"; }
        return name(p);
    }
    function name(p) {
        if (isExtra(p)) { return "Extra time " + (p - periods()); }
        if (periods() == 2) { return p == 1 ? "1st half" : "2nd half"; }
        return "Period " + p;
    }

    // ---------- Alerts, once a second ----------
    function tick() {
        ticks += 1;
        if (m != null && m["period"] > 0 && !m["end"]) {
            sampleHeart();
            var a = m["alert"];
            var key = "p" + m["period"];
            if (m["run"] && clockMs() >= periodMs() && a.indexOf(key) < 0) { a.add(key); buzz(3); saveMeta(); }
            var b = bins();
            for (var i = 0; i < b.size(); i += 1) {
                if (b[i][3] <= 0 && a.indexOf(b[i][4]) < 0) { a.add(b[i][4]); buzz(4); saveMeta(); }
            }
            var t = temps();
            for (var i = 0; i < t.size(); i += 1) {
                if (t[i][4] <= 0 && a.indexOf(t[i][5]) < 0) { a.add(t[i][5]); buzz(4); saveMeta(); }
            }
        }
        if (ticks % 15 == 0) { sync(); }
    }

    // ---------- Upload ----------
    function submit() { m["sub"] = 1; saveMeta(); addWork(fid); sync(); }
    function addWork(id) {
        var w = orElse(get("work"), []);
        if (w.indexOf(id) < 0) { w.add(id); put("work", w); }
    }
    function dropWork(id) { var w = orElse(get("work"), []); w.remove(id); put("work", w); }
    function meta(id) { return (fid != null && id == fid) ? m : get("m" + id); }

    function sync() {
        if (busy || token == null) { return; }
        // The open match's team sheets, once (player names in the number lists)
        if (m != null && fid != null && fid > 0 && m["sh"] == null) { loadSheet(); return; }
        var w = orElse(get("work"), []);
        for (var i = 0; i < w.size(); i += 1) {
            var id = w[i];
            var x = meta(id);
            if (x == null || x["lock"]) { dropWork(id); continue; }
            if (id < 0) {
                if (x["sub"] == 1) { sendQuick(id, x); return; }
                dropWork(id); continue;
            }
            if (x["sent"] < x["seq"]) { sendEvents(id, x); return; }
            if (x["sub"] == 1) { sendSubmit(id, x); return; }
            if (x["end"] && x["fe"] != null && x["fitDone"] != true) { sendFitness(id, x); return; }
            if (x["sub"] == 2) {
                // Done: free the watch's storage. The match stays listed as submitted until it leaves the server's list.
                for (var s = 0; s < x["seq"]; s += 1) { del("e" + id + "_" + s); }
            }
            dropWork(id);
        }
    }
    hidden function loadSheet() {
        busy = true;
        ctx = { "what" => "sheet", "id" => fid };
        Communications.makeWebRequest(server() + "api/watch/fixtures/" + fid + "/sheet", null,
            { :method => Communications.HTTP_REQUEST_METHOD_GET,
              :headers => { "Authorization" => "Bearer " + token },
              :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON }, method(:onResponse));
    }
    hidden function sendEvents(id, x) {
        var from = x["sent"]; var to = from + 8; if (to > x["seq"]) { to = x["seq"]; }
        var list = [];
        for (var s = from; s < to; s += 1) { var e = get("e" + id + "_" + s); if (e != null) { list.add(e); } }
        busy = true;
        ctx = { "what" => "events", "id" => id, "to" => to };
        Communications.makeWebRequest(server() + "api/fixtures/" + id + "/events", { "events" => list }, post(), method(:onResponse));
    }
    /** An unscheduled match: all of it in one request (safe to repeat: the server keys it by clientId). */
    hidden function sendQuick(id, x) {
        var list = [];
        for (var s = 0; s < x["seq"]; s += 1) { var e = get("e" + id + "_" + s); if (e != null) { list.add(e); } }
        var f = x["fx"];
        var body = { "clientId" => "q-" + deviceId + "-" + (-id), "startedAt" => orElse(x["started"], f["kickoff"]), "deviceId" => deviceId, "notes" => "",
                     "home" => { "name" => f["home"]["name"], "colour" => f["home"]["colour"] },
                     "away" => { "name" => f["away"]["name"], "colour" => f["away"]["colour"] }, "events" => list };
        busy = true;
        ctx = { "what" => "quick", "id" => id };
        Communications.makeWebRequest(server() + "api/quick-matches", body, post(), method(:onResponse));
    }
    hidden function sendSubmit(id, x) {
        busy = true;
        ctx = { "what" => "submit", "id" => id };
        Communications.makeWebRequest(server() + "api/fixtures/" + id + "/submit", { "notes" => "", "expectedEvents" => x["ok"] }, post(), method(:onResponse));
    }
    hidden function sendFitness(id, x) {
        var b = { "start" => x["fk"], "end" => x["fe"], "source" => x["gps"] ? "garmin-activity" : "garmin" };
        if (x["steps"] != null) { b["steps"] = x["steps"]; }
        if (x["dist"] != null) { b["distanceM"] = x["dist"]; if (!x["gps"]) { b["distanceEstimated"] = true; } }
        if (x["hn"] != null && x["hn"] > 0) { b["hrMin"] = x["hmin"]; b["hrMax"] = x["hmax"]; b["hrAvg"] = x["hs"] / x["hn"]; }
        if (x["kcal"] != null) { b["kcal"] = x["kcal"]; }
        busy = true;
        ctx = { "what" => "fitness", "id" => id };
        Communications.makeWebRequest(server() + "api/fixtures/" + id + "/fitness", b, post(), method(:onResponse));
    }
    hidden function post() {
        return { :method => Communications.HTTP_REQUEST_METHOD_POST,
                 :headers => { "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON, "Authorization" => "Bearer " + token },
                 :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON };
    }

    function onResponse(code, data) {
        busy = false;
        var c = ctx; ctx = null;
        if (c == null) { return; }
        var what = c["what"];
        if (code < 0 || code == 0) {
            // No phone, Bluetooth off, or no internet on the phone: everything stays on the watch and goes later.
            online = false;
            msg = (code == -104 || code == -2) ? "No phone connection" : "Waiting for signal (" + code + ")";
            WatchUi.requestUpdate();
            return;
        }
        online = true;
        if (what.equals("pair")) {
            if (code == 200 && data instanceof Lang.Dictionary && data["token"] != null) {
                token = data["token"]; put("token", token);
                var o = data["official"];
                official = (o instanceof Lang.Dictionary && o["name"] != null) ? o["name"] : "";
                put("official", official);
                msg = ""; refresh();
                if (onPaired != null) { var cb = onPaired; onPaired = null; cb.invoke(); }
            } else { msg = code == 429 ? "Too many tries: wait 15 min" : "Code not recognised"; }
        } else if (what.equals("list")) {
            if (code == 200 && data instanceof Lang.Dictionary) {
                var list = data["fixtures"];
                if (list instanceof Lang.Array) {
                    fixtures = list; put("fixtures", list);
                }
                if (data["presets"] != null) { presets = data["presets"]; put("presets", presets); }
                if (data["official"] != null) { official = data["official"]; put("official", official); }
                msg = "";
            } else if (code == 401) { msg = "Pair again"; unpair(); }
            else { msg = "Server said " + code; }
        } else if (what.equals("events")) {
            var id = c["id"]; var x = meta(id);
            if (x != null) {
                if (code == 200 && data instanceof Lang.Dictionary) {
                    var acc = data["accepted"]; if (acc instanceof Lang.Array) { x["ok"] = x["ok"] + acc.size(); }
                    var rej = data["rejected"];
                    if (rej instanceof Lang.Array) {
                        for (var i = 0; i < rej.size(); i += 1) {
                            if (rej[i] instanceof Lang.Dictionary && "other_device".equals(rej[i]["reason"])) { x["lock"] = true; }
                        }
                    }
                    x["sent"] = c["to"]; put("m" + id, x); msg = "";
                } else if (code == 401) { msg = "Pair again to upload"; }
                else if (code == 403) { x["lock"] = true; put("m" + id, x); msg = "Another device records this match"; }
                else if (code == 404) { dropWork(id); msg = "Match no longer on the server"; }
                else { msg = "Upload: server said " + code; }
            }
            if (code == 200) { sync(); }
        } else if (what.equals("sheet")) {
            var x = meta(c["id"]);
            if (x != null) {
                // Not available (no sheet, or refused): numbers only, don't ask again
                x["sh"] = (code == 200 && data instanceof Lang.Dictionary) ? data : { "home" => [], "away" => [] };
                put("m" + c["id"], x);
            }
            sync();
        } else if (what.equals("fitness")) {
            var x = meta(c["id"]);
            if (x != null && (code == 200 || code == 400 || code == 404)) { x["fitDone"] = true; put("m" + c["id"], x); }   // done (or refused: don't retry)
            if (code == 200) { sync(); }
        } else if (what.equals("quick")) {
            var id = c["id"]; var x = meta(id);
            if (x != null) {
                if (code == 200) { x["sub"] = 2; put("m" + id, x); msg = "Result saved"; dropWork(id); }
                else if (code == 401) { msg = "Pair again to upload"; }
                else { x["sub"] = 3; put("m" + id, x); dropWork(id); msg = "Server refused the match (" + code + ")"; }
            }
            if (code == 200) { sync(); }
        } else if (what.equals("submit")) {
            var id = c["id"]; var x = meta(id);
            if (x != null) {
                if (code == 200) { x["sub"] = 2; put("m" + id, x); msg = "Match submitted"; }
                else if (code == 409) { x["sent"] = 0; x["ok"] = 0; put("m" + id, x); msg = "Resending the match..."; }   // the server is missing events: send all again
                else { msg = "Submit: server said " + code; }
            }
            if (code == 200 || code == 409) { sync(); }
        }
        WatchUi.requestUpdate();
    }
}
