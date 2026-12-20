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
    let coinMargined: Bool?
    let dayLow: Double?
    let dayHigh: Double?
    let grid: GridInfo?

    var name: String { short ?? symbol ?? "Bot" }
    var paused: Bool { status == "paused" }
    /// Today's grid profit in USD (coin-margined bots earn in the coin, so multiply by price).
    var todayProfitUsd: Double? {
        guard let p = todayProfit, p.isFinite else { return nil }
        if coinMargined == true {
            guard let px = price, px.isFinite, px > 0 else { return nil }
            return p * px
        }
        return p
    }
}

struct Snap: Decodable {
    let ts: Double?
    let equity: Double?
    let todayPnl: Double?
    let bots: [BotSnap]?
}

enum SnapStore {
    static let relPaths = [
        "Library/Application Support/GridPilot/widget.json",
        "Library/Application Support/GridWatch/widget.json",
    ]

    /// Where the Mac app writes: first the widget's own sandbox folder (NSHomeDirectory() is the
    /// widget's container here), then the app's own folder in the real home.
    static var files: [URL] {
        let real = getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) }
        var out: [URL] = []
        for rel in relPaths {
            out.append(URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(rel))
            if let real { out.append(URL(fileURLWithPath: real).appendingPathComponent(rel)) }
        }
        return out
    }

    /// The newest readable snapshot, or why there is none (shown small on the widget).
    static func load() -> (Snap?, String?) {
        var problem: String? = nil
        var best: Snap? = nil
        for f in files {
            guard FileManager.default.fileExists(atPath: f.path) else { continue }
            do {
                let data = try Data(contentsOf: f)
                let s = try JSONDecoder().decode(Snap.self, from: data)
                if best == nil || (s.ts ?? 0) > (best?.ts ?? 0) { best = s }
            } catch let e as DecodingError {
                problem = "Data unreadable (\(String(describing: e).prefix(60)))"
            } catch {
                problem = "No access to GridPilot data"
            }
        }
        if best != nil { return (best, nil) }
        return (nil, problem)
    }
}

/// Int from a Double without ever trapping (NaN, infinity or huge values give nil).
func safeInt(_ d: Double) -> Int? {
    d.isFinite && abs(d) < 1e9 ? Int(d) : nil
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
    guard b.paused, let g = b.grid, let ref = b.pauseLine, let p = b.price, g.rows > 0 else { return nil }
    let c = gridCoordinate(g, p)
    guard let r = safeInt(ref.rounded()), r >= 0, r <= g.rows,
          let upRaw = safeInt(floor(c - Double(r) + 1e-9)),
          let downRaw = safeInt(floor(Double(r) - c + 1e-9)) else { return nil }
    let sells = min(max(0, upRaw), g.rows - r)
    let buys = min(max(0, downRaw), r)
    return sells > 0 ? sells : -buys
}

// MARK: - Formatting

func fmtPrice(_ p: Double?, _ precision: Int?) -> String {
    guard let p, p.isFinite else { return "—" }
    if p >= 10_000 { return String(format: "%.0f", p) }
    return String(format: "%.\(min(8, max(0, precision ?? 4)))f", p)
}

func fmtSigned(_ n: Double?) -> String {
    guard let n, n.isFinite else { return "—" }
    return (n >= 0 ? "+" : "−") + String(format: "%.2f", abs(n))
}

let upColor = Color(red: 0.20, green: 0.78, blue: 0.45)
let downColor = Color(red: 0.94, green: 0.33, blue: 0.33)
let warnColor = Color(red: 0.96, green: 0.65, blue: 0.14)

// MARK: - Timeline

struct Entry: TimelineEntry {
    let date: Date
    let snap: Snap?
    var problem: String? = nil
}

func makeEntry() -> Entry {
    let (snap, problem) = SnapStore.load()
    return Entry(date: Date(), snap: snap, problem: problem)
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: Date(), snap: nil) }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(makeEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let now = Date()
        let entry = makeEntry()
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
            Text(fmtSigned(bot.todayProfitUsd))
                .font(.system(size: 11).monospacedDigit())
                .foregroundStyle((bot.todayProfitUsd ?? 0) >= 0 ? upColor : downColor)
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
            Text(n > 0 ? "Resume now ≈ \(min(n, 1000) * (min(n, 1000) + 1) / 2) grids" : n < 0 ? "\(-n) buys waiting" : "Within one grid")
                .font(.system(size: 9)).foregroundStyle(.secondary)
        }
    }
}

struct Updated: View {
    let snap: Snap?
    var problem: String? = nil
    var body: some View {
        if let problem {
            Text(problem).font(.system(size: 9)).foregroundStyle(warnColor).lineLimit(2)
        } else if let ts = snap?.ts, ts.isFinite {
            let d = Date(timeIntervalSince1970: ts / 1000)
            let stale = Date().timeIntervalSince(d) > 15 * 60
            Text(stale ? "Updated \(d, style: .relative) ago" : "Updated \(d, style: .time)")
                .font(.system(size: 9))
                .foregroundStyle(stale ? warnColor : .secondary)
        } else {
            Text("Open GridPilot on this Mac").font(.system(size: 10)).foregroundStyle(.secondary)
        }
    }
}

struct SmallView: View {
    let snap: Snap?
    var problem: String? = nil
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
                        Text(b.gridsToday.flatMap { safeInt($0) }.map { String($0) } ?? "—")
                            .font(.system(size: 17, weight: .semibold).monospacedDigit())
                        Text("grids today").font(.system(size: 10)).foregroundStyle(.secondary)
                    }
                    Text("\(fmtSigned(b.todayProfitUsd)) today")
                        .font(.system(size: 12).monospacedDigit())
                        .foregroundStyle((b.todayProfitUsd ?? 0) >= 0 ? upColor : downColor)
                }
            } else {
                Text("GridPilot").font(.system(size: 13, weight: .semibold))
            }
            Spacer(minLength: 0)
            Updated(snap: snap, problem: problem)
        }
    }
}

struct DayRangeBar: View {
    let bot: BotSnap
    var body: some View {
        if let rawLow = bot.dayLow, let rawHigh = bot.dayHigh, let px = bot.price,
           rawLow.isFinite, rawHigh.isFinite, px.isFinite {
            let low = min(rawLow, px)
            let high = max(rawHigh, px)
            let span = high - low
            let pct = span > 0 ? min(1.0, max(0.0, (px - low) / span)) : 0.5
            let extreme = pct <= 0.10 || pct >= 0.90
            let tint = pct < 0.48 ? upColor : pct > 0.52 ? downColor : Color.secondary
            VStack(spacing: 2) {
                HStack {
                    Text("L \(fmtPrice(low, bot.precision))")
                        .foregroundStyle(extreme && pct <= 0.5 ? tint : .secondary)
                    Spacer()
                    Text("\(bot.name) day range").foregroundStyle(.secondary)
                    Spacer()
                    Text("H \(fmtPrice(high, bot.precision))")
                        .foregroundStyle(extreme && pct >= 0.5 ? tint : .secondary)
                }
                .font(.system(size: 8.5).monospacedDigit())
                GeometryReader { geo in
                    let w = geo.size.width
                    let mid = w * 0.5
                    let pos = w * pct
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.secondary.opacity(0.25)).frame(height: 4)
                        Capsule()
                            .fill(tint.opacity(0.85))
                            .frame(width: max(3, abs(pos - mid)), height: 4)
                            .offset(x: min(mid, pos))
                        Circle()
                            .fill(tint)
                            .frame(width: 7, height: 7)
                            .shadow(color: extreme ? tint.opacity(0.9) : .clear, radius: extreme ? 4 : 0)
                            .offset(x: max(0, min(w - 7, pos - 3.5)))
                    }
                }
                .frame(height: 7)
            }
        }
    }
}

struct MediumView: View {
    let snap: Snap?
    var problem: String? = nil
    var body: some View {
        let bots = snap?.bots?.filter { $0.status != "canceled" } ?? []
        let paused = bots.first(where: { $0.paused && $0.pauseLine != nil })
        let primary = bots.first(where: { $0.dayLow != nil && $0.dayHigh != nil && $0.price != nil })
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("GridPilot").font(.system(size: 12, weight: .semibold))
                    Spacer()
                    if let eq = snap?.equity {
                        Text(String(format: "$%.2f", eq)).font(.system(size: 12).monospacedDigit())
                        Text(fmtSigned(snap?.todayPnl))
                            .font(.system(size: 11).monospacedDigit())
                            .foregroundStyle((snap?.todayPnl ?? 0) >= 0 ? upColor : downColor)
                    }
                }
                ForEach(bots.prefix(3)) { BotRow(bot: $0) }
                if bots.isEmpty { Text("No bots yet. Open GridPilot.").font(.system(size: 11)).foregroundStyle(.secondary) }
                if let primary { DayRangeBar(bot: primary) }
                Spacer(minLength: 0)
                Updated(snap: snap, problem: problem)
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
            if family == .systemSmall {
                SmallView(snap: entry.snap, problem: entry.problem)
            } else {
                MediumView(snap: entry.snap, problem: entry.problem)
            }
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
        .configurationDisplayName("GridPilot")
        .description("Your grid bots: price, grids and profit today, and the paused counter.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
