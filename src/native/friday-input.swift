// friday-input: FRIDAY's hands on macOS. Mouse, keyboard and permission checks, nothing else.
// Every use is approved by the user first (FRIDAY's policy); macOS also requires the
// Accessibility permission for clicks and keys, and Screen Recording for screenshots.
//
//   friday-input access                  accessibility=true|false screen=true|false
//   friday-input ask                     shows the macOS Accessibility prompt
//   friday-input screen                  main display size in points: "1512 982"
//   friday-input move X Y
//   friday-input click X Y [left|right|double]
//   friday-input drag X1 Y1 X2 Y2
//   friday-input scroll X Y DX DY        positive DY scrolls down
//   friday-input type TEXT
//   friday-input key cmd+shift+t
import ApplicationServices
import CoreGraphics
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(1)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { fail("usage: friday-input access|ask|screen|move|click|drag|scroll|type|key ...") }

func number(_ i: Int) -> Double {
    guard args.count > i, let v = Double(args[i]) else { fail("expected a number at argument \(i)") }
    return v
}

let source = CGEventSource(stateID: .hidSystemState)

func post(_ event: CGEvent?) {
    event?.post(tap: .cghidEventTap)
    usleep(12_000)
}

func mouse(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left, clicks: Int64 = 1) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    e?.setIntegerValueField(.mouseEventClickState, value: clicks)
    post(e)
}

func requireTrusted() {
    if !AXIsProcessTrusted() {
        fail("Accessibility permission is missing: System Settings > Privacy & Security > Accessibility, allow the app FRIDAY runs in (Terminal, or Electron).")
    }
}

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
    "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
    "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41,
    "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101,
    "f10": 109, "f11": 103, "f12": 111, "home": 115, "pageup": 116, "forwarddelete": 117, "end": 119, "pagedown": 121,
    "left": 123, "right": 124, "down": 125, "up": 126,
]
let modifierFlags: [String: CGEventFlags] = [
    "cmd": .maskCommand, "command": .maskCommand, "shift": .maskShift, "alt": .maskAlternate, "option": .maskAlternate,
    "opt": .maskAlternate, "ctrl": .maskControl, "control": .maskControl, "fn": .maskSecondaryFn,
]

switch command {
case "access":
    print("accessibility=\(AXIsProcessTrusted()) screen=\(CGPreflightScreenCaptureAccess())")

case "ask":
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    print(AXIsProcessTrustedWithOptions(options) ? "true" : "false")

case "screen":
    let b = CGDisplayBounds(CGMainDisplayID())
    print("\(Int(b.width)) \(Int(b.height))")

case "move":
    requireTrusted()
    mouse(.mouseMoved, CGPoint(x: number(1), y: number(2)))

case "click":
    requireTrusted()
    let p = CGPoint(x: number(1), y: number(2))
    let kind = args.count > 3 ? args[3] : "left"
    mouse(.mouseMoved, p)
    switch kind {
    case "right":
        mouse(.rightMouseDown, p, .right)
        mouse(.rightMouseUp, p, .right)
    case "double":
        mouse(.leftMouseDown, p, clicks: 1)
        mouse(.leftMouseUp, p, clicks: 1)
        mouse(.leftMouseDown, p, clicks: 2)
        mouse(.leftMouseUp, p, clicks: 2)
    default:
        mouse(.leftMouseDown, p)
        mouse(.leftMouseUp, p)
    }

case "drag":
    requireTrusted()
    let from = CGPoint(x: number(1), y: number(2))
    let to = CGPoint(x: number(3), y: number(4))
    mouse(.mouseMoved, from)
    mouse(.leftMouseDown, from)
    for i in 1...20 {
        let t = Double(i) / 20
        mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t))
    }
    mouse(.leftMouseUp, to)

case "scroll":
    requireTrusted()
    mouse(.mouseMoved, CGPoint(x: number(1), y: number(2)))
    let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-number(4)), wheel2: Int32(-number(3)), wheel3: 0)
    post(e)

case "type":
    requireTrusted()
    guard args.count > 1 else { fail("type needs text") }
    let text = args.dropFirst().joined(separator: " ")
    for ch in text {
        let units = Array(String(ch).utf16)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
            e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            post(e)
        }
    }

case "key":
    requireTrusted()
    guard args.count > 1 else { fail("key needs a combination like cmd+t") }
    let parts = args[1].lowercased().split(separator: "+").map(String.init)
    var flags: CGEventFlags = []
    var code: CGKeyCode? = nil
    for p in parts {
        if let f = modifierFlags[p] { flags.insert(f) } else if let k = keyCodes[p] { code = k } else { fail("unknown key: \(p)") }
    }
    guard let key = code else { fail("no key in \(args[1])") }
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down)
        e?.flags = flags
        post(e)
    }

default:
    fail("unknown command: \(command)")
}
