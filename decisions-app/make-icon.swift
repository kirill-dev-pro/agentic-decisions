// Рисует значок приложения: swift make-icon.swift icon.png
import AppKit

let side = 1024.0
let image = NSImage(size: NSSize(width: side, height: side))
image.lockFocus()

let tile = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 185, yRadius: 185)
let top = NSColor(calibratedRed: 0.99, green: 0.70, blue: 0.27, alpha: 1)
let bottom = NSColor(calibratedRed: 0.85, green: 0.37, blue: 0.08, alpha: 1)
NSGradient(colors: [bottom, top])?.draw(in: tile, angle: 90)

let config = NSImage.SymbolConfiguration(pointSize: 400, weight: .semibold)
if let symbol = NSImage(systemSymbolName: "arrow.triangle.branch", accessibilityDescription: nil)?.withSymbolConfiguration(config) {
    let white = NSImage(size: symbol.size)
    white.lockFocus()
    symbol.draw(at: .zero, from: .zero, operation: .sourceOver, fraction: 1)
    NSColor.white.set()
    NSRect(origin: .zero, size: symbol.size).fill(using: .sourceAtop)
    white.unlockFocus()
    white.draw(at: NSPoint(x: (side - white.size.width) / 2, y: (side - white.size.height) / 2), from: .zero, operation: .sourceOver, fraction: 1)
}
image.unlockFocus()

guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
      let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
