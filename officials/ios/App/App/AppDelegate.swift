import UIKit
import Capacitor
import AVFoundation
import MediaPlayer

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

// MARK: - Sport101 Officials: voice comms
// Kept in this file so Xcode builds it without changes to the project.

/// The app's main screen, with our own native part registered.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(OfficialsAudioPlugin())
    }
}

/// Voice comms in the installed app.
///  startVoice: call audio (microphone + earpiece, Bluetooth headsets allowed), kept running in the background
///              (Info.plist: background mode "audio"), the screen kept on, and the earpiece button passed to the app
///              as a "mediaButton" event (push-to-talk).
///  stopVoice:  undoes all of that.
@objc(OfficialsAudioPlugin)
public class OfficialsAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OfficialsAudioPlugin"
    public let jsName = "OfficialsAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startVoice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopVoice", returnType: CAPPluginReturnPromise)
    ]

    @objc func startVoice(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "Match Comms"
        DispatchQueue.main.async {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
            try? session.setActive(true)
            let center = MPRemoteCommandCenter.shared()
            for command in [center.togglePlayPauseCommand, center.playCommand, center.pauseCommand] {
                command.removeTarget(nil)
                command.isEnabled = true
                command.addTarget { [weak self] _ in
                    self?.notifyListeners("mediaButton", data: [:])
                    return .success
                }
            }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: title]
            UIApplication.shared.isIdleTimerDisabled = true
            call.resolve()
        }
    }

    @objc func stopVoice(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let center = MPRemoteCommandCenter.shared()
            for command in [center.togglePlayPauseCommand, center.playCommand, center.pauseCommand] { command.removeTarget(nil) }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            UIApplication.shared.isIdleTimerDisabled = false
            call.resolve()
        }
    }
}
