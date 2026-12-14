// GridWatch desktop widgets for macOS.
//
// The widget never talks to Pionex and never sees the API key. The GridWatch Mac app writes the
// latest numbers to ~/Library/Application Support/GridWatch/widget.json (the same snapshot the
// Android widget reads), and this widget only reads that file. macOS decides how often widgets
// refresh; the timeline asks for every 5 minutes. Widgets never pause or resume anything.

import SwiftUI
import WidgetKit

// MARK: - Snapshot (written by apps/desktop/src/main.ts)

struct GridInfo: Decodable {
    let lower: Double
    let upper: Double
    let rows: Int
    let mode: String?
}

struct BotSnap: Decodable, Identifiable {
    let id: String
    let short: String?
    let symbol: String?
    let status: String?
    let price: Double?
    let precision: Int?
    let todayProfit: Double?
    let gridsToday: Double?
    let pauseLine: Double?
    let grid: GridInfo?

    var name: String { short ?? symbol ?? "Bot" }
    var paused: Bool { status == "paused" }
}

struct Snap: Decodable {
    let ts: Double?
    let equity: Double?
    let todayPnl: Double?
    let bots: [BotSnap]?
}

enum SnapStore {
    /// The real home folder: inside the sandbox NSHomeDirectory() is the widget's own container.
    static var file: URL {
        let home = getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) } ?? NSHomeDirectory()
        return URL(fileURLWithPath: home)
            .appendingPathComponent("Library/Application Support/GridWatch/widget.json")
    }

    static func load() -> Snap? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(Snap.self, from: data)
    }
}

// MARK: - Grid maths (same as the app's grid/levels.ts and the Android widget)

func gridCoordinate(_ g: GridInfo, _ price: Double) -> Double {
    guard g.rows > 0, g.upper > g.lower else { return 0 }
    switch g.mode {
    case "inverse":
        let hi = 1 / g.lower, lo = 1 / g.upper
        return (hi - 1 / price) * Double(g.rows) / (hi - lo)
    case "geometric" where g.lower > 0 && price > 0:
        let ratio = pow(g.upper / g.lower, 1 / Double(g.rows))
        return log(price / g.lower) / log(ratio)
    default:
        return (price - g.lower) / ((g.upper - g.lower) / Double(g.rows))
    }
}

/// Lines crossed since the pause: + up (sells waiting), − down (buys waiting).
func linesSincePause(_ b: BotSnap) -> Int? {
    guard b.paused, let g = b.grid, let ref = b.pauseLine, let p = b.price else { return nil }
    let c = gridCoordinate(g, p)
    let r = Int(ref.rounded())
    let up = max(0, Int(floor(c - Double(r) + 1e-9)))
    let down = max(0, Int(floor(Double(r) - c + 1e-9)))
    let sells = min(up, g.rows - r)
    let buys = min(down, r)
    return sells > 0 ? sells : -buys
}

// MARK: - Formatting

func fmtPrice(_ p: Double?, _ precision: Int?) -> String {
    guard let p else { return "—" }
    if p >= 10_000 { return String(format: "%.0f", p) }
    return String(format: "%.\(min(8, max(0, precision ?? 4)))f", p)
}

func fmtSigned(_ n: Double?) -> String {
    guard let n else { return "—" }
    return (n >= 0 ? "+" : "−") + String(format: "%.2f", abs(n))
}

let upColor = Color(red: 0.20, green: 0.78, blue: 0.45)
let downColor = Color(red: 0.94, green: 0.33, blue: 0.33)
let warnColor = Color(red: 0.96, green: 0.65, blue: 0.14)

// MARK: - Timeline

struct Entry: TimelineEntry {
    let date: Date
    let snap: Snap?
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: Date(), snap: nil) }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), snap: SnapStore.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let now = Date()
        let entry = Entry(date: now, snap: SnapStore.load())
        completion(Timeline(entries: [entry], policy: .after(now.addingTimeInterval(5 * 60))))
    }
}

// MARK: - Views

struct BotRow: View {
    let bot: BotSnap
    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(bot.paused ? warnColor : bot.status == "running" ? upColor : .secondary)
                .frame(width: 6, height: 6)
            Text(bot.name).font(.system(size: 12, weight: .semibold))
            if bot.paused { Text("PAUSED").font(.system(size: 9, weight: .bold)).foregroundStyle(warnColor) }
            Spacer(minLength: 4)
            Text(fmtPrice(bot.price, bot.precision)).font(.system(size: 12).monospacedDigit())
            Text(fmtSigned(bot.todayProfit))
                .font(.system(size: 11).monospacedDigit())
                .foregroundStyle((bot.todayProfit ?? 0) >= 0 ? upColor : downColor)
                .frame(minWidth: 44, alignment: .trailing)
        }
    }
}

struct PausedBox: View {
    let bot: BotSnap
    var body: some View {
        let n = linesSincePause(bot) ?? 0
        VStack(spacing: 2) {
            Text("\(bot.name) PAUSED").font(.system(size: 10, weight: .bold)).foregroundStyle(warnColor)
            Text(n > 0 ? "↑\(n)" : n < 0 ? "↓\(-n)" : "0")
                .font(.system(size: 30, weight: .bold).monospacedDigit())
                .foregroundStyle(n > 0 ? downColor : n < 0 ? upColor : .primary)
            Text("GRID LINES CROSSED").font(.system(size: 8, weight: .medium)).foregroundStyle(.secondary)
            Text(n > 0 ? "Resume now ≈ \(n * (n + 1) / 2) grids" : n < 0 ? "\(-n) buys waiting" : "Within one grid")
                .font(.system(size: 9)).foregroundStyle(.secondary)
        }
    }
}

struct Updated: View {
    let snap: Snap?
    var body: some View {
        if let ts = snap?.ts {
            let d = Date(timeIntervalSince1970: ts / 1000)
            let stale = Date().timeIntervalSince(d) > 15 * 60
            Text(stale ? "Updated \(d, style: .relative) ago" : "Updated \(d, style: .time)")
                .font(.system(size: 9))
                .foregroundStyle(stale ? warnColor : .secondary)
        } else {
            Text("Open GridWatch on this Mac").font(.system(size: 10)).foregroundStyle(.secondary)
        }
    }
}

struct SmallView: View {
    let snap: Snap?
    var body: some View {
        let bots = snap?.bots ?? []
        let main = bots.first(where: { $0.status == "running" }) ?? bots.first
        VStack(alignment: .leading, spacing: 4) {
            if let b = main {
                if b.paused {
                    PausedBox(bot: b).frame(maxWidth: .infinity)
                } else {
                    HStack {
                        Text(b.name).font(.system(size: 13, weight: .semibold))
                        Spacer()
                        Circle().fill(upColor).frame(width: 6, height: 6)
                    }
                    Text(fmtPrice(b.price, b.precision))
                        .font(.system(size: 26, weight: .semibold).monospacedDigit())
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                    HStack(alignment: .firstTextBaseline) {
                        Text(b.gridsToday.map { String(Int($0)) } ?? "—")
                            .font(.system(size: 17, weight: .semibold).monospacedDigit())
                        Text("grids today").font(.system(size: 10)).foregroundStyle(.secondary)
                    }
                    Text("\(fmtSigned(b.todayProfit)) today")
                        .font(.system(size: 12).monospacedDigit())
                        .foregroundStyle((b.todayProfit ?? 0) >= 0 ? upColor : downColor)
                }
            } else {
                Text("GridWatch").font(.system(size: 13, weight: .semibold))
            }
            Spacer(minLength: 0)
            Updated(snap: snap)
        }
    }
}

struct MediumView: View {
    let snap: Snap?
    var body: some View {
        let bots = snap?.bots?.filter { $0.status != "canceled" } ?? []
        let paused = bots.first(where: { $0.paused && $0.pauseLine != nil })
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("GridWatch").font(.system(size: 12, weight: .semibold))
                    Spacer()
                    if let eq = snap?.equity {
                        Text(String(format: "$%.2f", eq)).font(.system(size: 12).monospacedDigit())
                        Text(fmtSigned(snap?.todayPnl))
                            .font(.system(size: 11).monospacedDigit())
                            .foregroundStyle((snap?.todayPnl ?? 0) >= 0 ? upColor : downColor)
                    }
                }
                ForEach(bots.prefix(3)) { BotRow(bot: $0) }
                if bots.isEmpty { Text("No bots yet. Open GridWatch.").font(.system(size: 11)).foregroundStyle(.secondary) }
                Spacer(minLength: 0)
                Updated(snap: snap)
            }
            if let p = paused {
                PausedBox(bot: p).frame(width: 110)
            }
        }
    }
}

struct WidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: Entry
    var body: some View {
        Group {
            if family == .systemSmall { SmallView(snap: entry.snap) } else { MediumView(snap: entry.snap) }
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }
}

@main
struct GridWatchWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "GridWatchWidget", provider: Provider()) { entry in
            WidgetView(entry: entry)
        }
        .configurationDisplayName("GridWatch")
        .description("Your grid bots: price, grids and profit today, and the paused counter.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
