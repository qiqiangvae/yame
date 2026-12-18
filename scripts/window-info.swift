import CoreGraphics
import Foundation

let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []

for window in windows {
    let owner = (window[kCGWindowOwnerName as String] as? String) ?? ""
    let name = (window[kCGWindowName as String] as? String) ?? ""
    let layer = (window[kCGWindowLayer as String] as? Int) ?? -1
    guard layer == 0 else { continue }
    guard owner.lowercased() == "yame" else { continue }
    let number = (window[kCGWindowNumber as String] as? Int) ?? 0
    var boundsText = "0,0,0,0"
    if let boundsDict = window[kCGWindowBounds as String] as? [String: Any],
       let bounds = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) {
        boundsText = "\(Int(bounds.origin.x)),\(Int(bounds.origin.y)),\(Int(bounds.width)),\(Int(bounds.height))"
    }
    print("\(number) \(boundsText) \(owner) \(name)")
}