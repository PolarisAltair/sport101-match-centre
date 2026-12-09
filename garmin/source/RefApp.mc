using Toybox.Application;
using Toybox.WatchUi;
using Toybox.Timer;

var gStore = null;

/** The one Store the whole app shares. */
function ref() { return $.gStore; }

class RefApp extends Application.AppBase {
    hidden var timer = null;

    function initialize() { AppBase.initialize(); }

    function onStart(state) {
        $.gStore = new Store();
        timer = new Timer.Timer();
        timer.start(method(:onTick), 1000, true);
        $.gStore.refresh();
    }

    function onStop(state) {
        if (timer != null) { timer.stop(); }
        if ($.gStore != null) { $.gStore.saveMeta(); }
    }

    function onTick() {
        $.gStore.tick();
        WatchUi.requestUpdate();
    }

    function getInitialView() {
        if ($.gStore.isPaired()) { return [new HomeView(), new HomeDelegate()]; }
        var v = new PairView();
        return [v, new PairDelegate(v)];
    }
}
