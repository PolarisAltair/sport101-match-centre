// Pairing: the referee opens the phone's referee app → Menu → Pair watch, and enters the 6-digit code here.
// UP / DOWN change the digit, START goes to the next digit (and pairs after the sixth), BACK goes back a digit.
// On a touchscreen: tap the top half for +1, the bottom half for -1, and swipe or press the button to move on.
using Toybox.WatchUi;
using Toybox.Graphics;
using Toybox.System;

class PairView extends WatchUi.View {
    var digits = [0, 0, 0, 0, 0, 0];
    var pos = 0;

    function initialize() { View.initialize(); }

    function onUpdate(dc) {
        var w = dc.getWidth(); var h = dc.getHeight();
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK); dc.clear();
        dc.drawText(w / 2, h * 0.16, Graphics.FONT_XTINY, "Phone: Ref app > Menu", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        dc.drawText(w / 2, h * 0.25, Graphics.FONT_XTINY, "> Pair watch. Enter code:", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        var cw = w / 9; var x0 = w / 2 - cw * 3 + cw / 2;
        for (var i = 0; i < 6; i += 1) {
            var x = x0 + i * cw;
            if (i == pos) {
                dc.setColor(Graphics.COLOR_GREEN, Graphics.COLOR_TRANSPARENT);
                dc.fillRectangle(x - cw / 2 + 2, h * 0.58, cw - 4, 4);
            }
            dc.setColor(i == pos ? Graphics.COLOR_GREEN : Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x, h * 0.46, Graphics.FONT_NUMBER_MILD, digits[i].toString(), Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        }
        dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
        var m = ref().msg;
        dc.drawText(w / 2, h * 0.72, Graphics.FONT_XTINY, m.equals("") ? "UP/DOWN digit, START next" : m, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    function change(d) { digits[pos] = (digits[pos] + d + 10) % 10; WatchUi.requestUpdate(); }
    function next() {
        if (pos < 5) { pos += 1; WatchUi.requestUpdate(); return; }
        var code = "";
        for (var i = 0; i < 6; i += 1) { code += digits[i].toString(); }
        ref().pair(code);
        WatchUi.requestUpdate();
    }
    function back() { if (pos > 0) { pos -= 1; WatchUi.requestUpdate(); return true; } return false; }
}

class PairDelegate extends WatchUi.BehaviorDelegate {
    hidden var v;
    function initialize(view) { BehaviorDelegate.initialize(); v = view; ref().onPaired = method(:pairedNow); }
    /** Once paired: on to the match list. */
    function pairedNow() { WatchUi.switchToView(new HomeView(), new HomeDelegate(), WatchUi.SLIDE_LEFT); }
    function view() { return v; }
    function onPreviousPage() { view().change(1); return true; }
    function onNextPage() { view().change(-1); return true; }
    function onSelect() {
        view().next();
        return true;
    }
    /** BACK on the first digit: New match (no fixture), unscheduled matches, or exit. */
    function onBack() { if (!view().back()) { showMatches(); } return true; }
    function onTap(evt) {
        var y = evt.getCoordinates()[1];
        var h = System.getDeviceSettings().screenHeight;
        view().change(y < h / 2 ? 1 : -1);
        return true;
    }
}
