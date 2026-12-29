#!/usr/bin/env swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func makeSolirPrismSPath(transform: CGAffineTransform = .identity) -> CGPath {
    var tx = transform
    let p = CGMutablePath()

    p.move(to: CGPoint(x: 19.2, y: 7.7))
    p.addLine(to: CGPoint(x: 12.0, y: 3.3))
    p.addLine(to: CGPoint(x: 4.8, y: 7.7))
    p.addLine(to: CGPoint(x: 4.8, y: 11.3))
    p.addLine(to: CGPoint(x: 11.3, y: 15.2))
    p.addLine(to: CGPoint(x: 11.3, y: 11.7))
    p.addLine(to: CGPoint(x: 7.9, y: 9.6))
    p.addLine(to: CGPoint(x: 12.0, y: 7.1))
    p.addLine(to: CGPoint(x: 16.1, y: 9.6))
    p.closeSubpath()

    p.move(to: CGPoint(x: 4.8, y: 16.3))
    p.addLine(to: CGPoint(x: 12.0, y: 20.7))
    p.addLine(to: CGPoint(x: 19.2, y: 16.3))
    p.addLine(to: CGPoint(x: 19.2, y: 12.7))
    p.addLine(to: CGPoint(x: 12.7, y: 8.8))
    p.addLine(to: CGPoint(x: 12.7, y: 12.3))
    p.addLine(to: CGPoint(x: 16.1, y: 14.4))
    p.addLine(to: CGPoint(x: 12.0, y: 16.9))
    p.addLine(to: CGPoint(x: 7.9, y: 14.4))
    p.closeSubpath()

    return p.copy(using: &tx) ?? p
}

func loadMasterIcon(at path: String) -> CGImage? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

func iconCanvas(width: Int, height: Int) -> (CGContext, CGColorSpace)? {
    let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    return (ctx, cs)
}

func iconContext(size: Int) -> (CGContext, CGColorSpace)? {
    return iconCanvas(width: size, height: size)
}

func resizeImage(_ image: CGImage, size: Int) -> CGImage? {
    guard let (ctx, _) = iconContext(size: size) else { return nil }
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
    return ctx.makeImage()
}

func drawSolirVectorIcon(size: Int, isDark: Bool) -> CGImage? {
    guard let (ctx, cs) = iconContext(size: size) else { return nil }

    let s = CGFloat(size)
    ctx.translateBy(x: 0, y: s)
    ctx.scaleBy(x: 1, y: -1)
    ctx.scaleBy(x: s / 128.0, y: s / 128.0)

    let tileRect = CGRect(x: 12.5, y: 12.5, width: 103, height: 103)
    let cornerRadius: CGFloat = 23.2
    let tilePath = CGPath(roundedRect: tileRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    ctx.saveGState()
    ctx.addPath(tilePath)
    ctx.clip()

    let bgColors: CFArray = if isDark {
        [
            CGColor(colorSpace: cs, components: [0.165, 0.169, 0.180, 1.0])!,
            CGColor(colorSpace: cs, components: [0.102, 0.106, 0.114, 1.0])!,
            CGColor(colorSpace: cs, components: [0.067, 0.067, 0.075, 1.0])!,
        ] as CFArray
    } else {
        [
            CGColor(colorSpace: cs, components: [0.988, 0.984, 0.976, 1.0])!,
            CGColor(colorSpace: cs, components: [0.953, 0.941, 0.922, 1.0])!,
            CGColor(colorSpace: cs, components: [0.914, 0.898, 0.871, 1.0])!,
        ] as CFArray
    }
    if let grad = CGGradient(colorsSpace: cs, colors: bgColors, locations: [0.0, 0.45, 1.0]) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: 64, y: 12.5),
            end: CGPoint(x: 64, y: 115.5),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
    }

    let glowColors: CFArray = if isDark {
        [
            CGColor(colorSpace: cs, components: [1.0, 1.0, 1.0, 0.12])!,
            CGColor(colorSpace: cs, components: [1.0, 1.0, 1.0, 0.0])!,
        ] as CFArray
    } else {
        [
            CGColor(colorSpace: cs, components: [1.0, 1.0, 1.0, 0.65])!,
            CGColor(colorSpace: cs, components: [1.0, 1.0, 1.0, 0.0])!,
        ] as CFArray
    }
    if let glow = CGGradient(colorsSpace: cs, colors: glowColors, locations: [0.0, 1.0]) {
        let center = CGPoint(x: 64, y: 24)
        ctx.drawRadialGradient(glow, startCenter: center, startRadius: 0, endCenter: center, endRadius: 64, options: [])
    }
    ctx.restoreGState()

    ctx.saveGState()
    let borderRect = tileRect.insetBy(dx: 1.0, dy: 1.0)
    let borderPath = CGPath(roundedRect: borderRect, cornerWidth: cornerRadius - 1.0, cornerHeight: cornerRadius - 1.0, transform: nil)
    let strokeColor = if isDark {
        CGColor(colorSpace: cs, components: [1.0, 1.0, 1.0, 0.22])!
    } else {
        CGColor(colorSpace: cs, components: [0.086, 0.082, 0.075, 0.12])!
    }
    ctx.setStrokeColor(strokeColor)
    ctx.setLineWidth(1.5)
    ctx.addPath(borderPath)
    ctx.strokePath()
    ctx.restoreGState()

    let markTx = CGAffineTransform(translationX: 30, y: 30).scaledBy(x: 2.8333, y: 2.8333)
    let fillColor = if isDark {
        CGColor(colorSpace: cs, components: [0.957, 0.957, 0.965, 1.0])!
    } else {
        CGColor(colorSpace: cs, components: [0.086, 0.082, 0.075, 1.0])!
    }
    ctx.setFillColor(fillColor)
    ctx.addPath(makeSolirPrismSPath(transform: markTx))
    ctx.fillPath()

    return ctx.makeImage()
}

func drawTrayTemplateIcon(width: Int, height: Int) -> CGImage? {
    guard let (ctx, cs) = iconCanvas(width: width, height: height) else { return nil }

    ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.translateBy(x: 0, y: CGFloat(height))
    ctx.scaleBy(x: 1, y: -1)

    let scale = CGFloat(height) / 24.0
    let tx = CGFloat(width) / 2.0 - 12.0 * scale
    let ty = CGFloat(height) / 2.0 - 12.0 * scale
    let markTx = CGAffineTransform(translationX: tx, y: ty).scaledBy(x: scale, y: scale)

    ctx.setFillColor(CGColor(colorSpace: cs, components: [0.0, 0.0, 0.0, 1.0])!)
    ctx.addPath(makeSolirPrismSPath(transform: markTx))
    ctx.fillPath()

    return ctx.makeImage()
}

func renderIcon(size: Int, master: CGImage?, isDark: Bool) -> CGImage {
    let img = master.flatMap { resizeImage($0, size: size) } ?? drawSolirVectorIcon(size: size, isDark: isDark)
    guard let rendered = img else {
        fatalError("Failed to generate icon at size \(size)")
    }
    return rendered
}

func writePNG(_ image: CGImage, to url: URL) throws {
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw NSError(domain: "IconGen", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create PNG destination"])
    }
    CGImageDestinationAddImage(dest, image, nil)
    if !CGImageDestinationFinalize(dest) {
        throw NSError(domain: "IconGen", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to finalize PNG"])
    }
}

struct AppIconSlot {
    let icnsFilename: String
    let sizePoint: String
    let scale: String
    let px: Int
}

let slots: [AppIconSlot] = [
    AppIconSlot(icnsFilename: "icon_16x16.png", sizePoint: "16x16", scale: "1x", px: 16),
    AppIconSlot(icnsFilename: "icon_16x16@2x.png", sizePoint: "16x16", scale: "2x", px: 32),
    AppIconSlot(icnsFilename: "icon_32x32.png", sizePoint: "32x32", scale: "1x", px: 32),
    AppIconSlot(icnsFilename: "icon_32x32@2x.png", sizePoint: "32x32", scale: "2x", px: 64),
    AppIconSlot(icnsFilename: "icon_128x128.png", sizePoint: "128x128", scale: "1x", px: 128),
    AppIconSlot(icnsFilename: "icon_128x128@2x.png", sizePoint: "128x128", scale: "2x", px: 256),
    AppIconSlot(icnsFilename: "icon_256x256.png", sizePoint: "256x256", scale: "1x", px: 256),
    AppIconSlot(icnsFilename: "icon_256x256@2x.png", sizePoint: "256x256", scale: "2x", px: 512),
    AppIconSlot(icnsFilename: "icon_512x512.png", sizePoint: "512x512", scale: "1x", px: 512),
    AppIconSlot(icnsFilename: "icon_512x512@2x.png", sizePoint: "512x512", scale: "2x", px: 1024),
]

let cwd = FileManager.default.currentDirectoryPath
let outPath = CommandLine.arguments.dropFirst().first ?? cwd + "/apps/desktop/src-tauri/icons/icon.icns"

let darkMaster = loadMasterIcon(at: cwd + "/apps/desktop/src-tauri/icons/AppIcon-Dark.png")
    ?? loadMasterIcon(at: cwd + "/apps/desktop/src-tauri/icons/icon.png")
let lightMaster = loadMasterIcon(at: cwd + "/apps/desktop/src-tauri/icons/AppIcon-Light.png")

let fm = FileManager.default
let outURL = URL(fileURLWithPath: outPath)
let resourcesDir = outURL.deletingLastPathComponent()
try fm.createDirectory(at: resourcesDir, withIntermediateDirectories: true)

let iconsetURL = fm.temporaryDirectory.appendingPathComponent("Solir_\(UUID().uuidString).iconset")
try fm.createDirectory(at: iconsetURL, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: iconsetURL) }

for slot in slots {
    let img = renderIcon(size: slot.px, master: darkMaster, isDark: true)
    try writePNG(img, to: iconsetURL.appendingPathComponent(slot.icnsFilename))
}

let proc = Process()
proc.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
proc.arguments = ["-c", "icns", iconsetURL.path, "-o", outURL.path]
try proc.run()
proc.waitUntilExit()
if proc.terminationStatus != 0 {
    exit(proc.terminationStatus)
}
print("Generated \(outURL.path)")

let xcassetsURL = resourcesDir.appendingPathComponent("Assets.xcassets")
let appiconsetURL = xcassetsURL.appendingPathComponent("AppIcon.appiconset")
if fm.fileExists(atPath: xcassetsURL.path) {
    try fm.removeItem(at: xcassetsURL)
}
try fm.createDirectory(at: appiconsetURL, withIntermediateDirectories: true)

let rootContents: [String: Any] = [
    "info": ["author": "xcode", "version": 1],
]
let rootData = try JSONSerialization.data(withJSONObject: rootContents, options: [.prettyPrinted, .sortedKeys])
try rootData.write(to: xcassetsURL.appendingPathComponent("Contents.json"))

var imagesJSON: [[String: Any]] = []
for slot in slots {
    let lightFile = "icon_\(slot.sizePoint)_\(slot.scale)_light.png"
    let lightImg = renderIcon(size: slot.px, master: lightMaster, isDark: false)
    try writePNG(lightImg, to: appiconsetURL.appendingPathComponent(lightFile))
    imagesJSON.append([
        "filename": lightFile,
        "idiom": "mac",
        "scale": slot.scale,
        "size": slot.sizePoint,
    ])

    let darkFile = "icon_\(slot.sizePoint)_\(slot.scale)_dark.png"
    let darkImg = renderIcon(size: slot.px, master: darkMaster, isDark: true)
    try writePNG(darkImg, to: appiconsetURL.appendingPathComponent(darkFile))
    imagesJSON.append([
        "appearances": [
            ["appearance": "luminosity", "value": "dark"],
        ],
        "filename": darkFile,
        "idiom": "mac",
        "scale": slot.scale,
        "size": slot.sizePoint,
    ])
}

let appiconContents: [String: Any] = [
    "images": imagesJSON,
    "info": ["author": "xcode", "version": 1],
]
let appiconData = try JSONSerialization.data(withJSONObject: appiconContents, options: [.prettyPrinted, .sortedKeys])
try appiconData.write(to: appiconsetURL.appendingPathComponent("Contents.json"))
print("Generated \(appiconsetURL.path) (Light + Dark 20 slots)")

for bundleSize in [32, 128] {
    let pngURL = resourcesDir.appendingPathComponent("\(bundleSize)x\(bundleSize).png")
    let img = renderIcon(size: bundleSize, master: darkMaster, isDark: true)
    try writePNG(img, to: pngURL)
    print("Generated \(pngURL.path)")
}

guard let trayTemplate = drawTrayTemplateIcon(width: 36, height: 44) else {
    fatalError("Failed to generate tray template icon")
}
let trayURL = resourcesDir.appendingPathComponent("tray-template@2x.png")
try writePNG(trayTemplate, to: trayURL)
print("Generated \(trayURL.path)")
