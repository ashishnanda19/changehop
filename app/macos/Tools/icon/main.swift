// Draws AppIcon.icns: the white mark on changehop's blue. Run Tools/icon.sh after changing the logo.
import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let px = size * scale
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: rep)!
        let c = context.cgContext
        c.translateBy(x: 0, y: CGFloat(px))
        c.scaleBy(x: CGFloat(px) / 1024, y: -CGFloat(px) / 1024)
        // Apple's grid: an 824 point shape on 1024.
        let box = CGRect(x: 100, y: 100, width: 824, height: 824)
        c.addPath(CGPath(roundedRect: box, cornerWidth: 185, cornerHeight: 185, transform: nil))
        c.setFillColor(CGColor(srgbRed: 0x2F / 255, green: 0x46 / 255, blue: 0xD8 / 255, alpha: 1))
        c.fillPath()
        c.translateBy(x: box.minX + 41, y: box.minY + 41)
        c.scaleBy(x: 7.42, y: 7.42)
        c.setStrokeColor(.white)
        c.setFillColor(.white)
        c.setLineWidth(9)
        c.setLineCap(.round)
        c.addPath(Logo.arc.cgPath)
        c.strokePath()
        c.addPath(Logo.solid.cgPath)
        c.fillPath()
        context.flushGraphics()
        try rep.representation(using: .png, properties: [:])!.write(to: folder.appending(path: "icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"))
    }
}
