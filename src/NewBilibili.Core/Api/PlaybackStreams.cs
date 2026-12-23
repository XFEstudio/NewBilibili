using System.Globalization;
using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed record PlaybackQuality(int Id, string Label, bool NeedVip = false, bool NeedLogin = false, bool DashOnly = false);
public sealed record PlaybackTrack(int Id, string Label, string[] Urls, string Codecs,
    int Width, int Height, int Bandwidth, string Init, string Index);
public sealed record PlaybackStreams(double Duration, PlaybackTrack[] Video, PlaybackTrack[] Audio,
    string[] Mp4, int Quality, string Label, PlaybackQuality[] Qualities);

public sealed partial class PlaybackApi
{
    public async Task<PlaybackStreams> GetStreamsAsync(string? bvid, long cid, long epId, int quality,
        bool mp4, CancellationToken ct, bool mobile = false)
    {
        if (epId <= 0 && !VideoParser.IsBvid(bvid)) throw new InvalidOperationException("视频编号无效");
        var contentId = Id(cid);
        var qn = quality is > 0 and <= 127 ? quality : 80;
        // DASH, HDR, 4K, Dolby, 8K and AV1 are advertised independently of the preferred qn.
        const string capabilities = "4048";
        var endpoint = epId > 0 ? $"pgc/player/web/playurl?ep_id={epId}" : $"x/player/playurl?bvid={bvid}";
        var format = mp4 ? "fnval=1&platform=html5" : $"fnval={capabilities}&fourk=1";
        if (mobile && !mp4) format += "&platform=html5";
        var route = $"{endpoint}&cid={contentId}&qn={qn}&fnver=0&{format}";
        if (!mp4 && epId <= 0)
        {
            // Keep the regular playurl route available when nav has no signing images.
            try
            {
                var options = new Dictionary<string, string>
                {
                    ["bvid"] = bvid!, ["cid"] = contentId, ["qn"] = Id(qn),
                    ["fnval"] = capabilities, ["fnver"] = "0", ["fourk"] = "1"
                };
                if (mobile) options["platform"] = "html5";
                var query = await ExploreWbi.QueryAsync(http, options, ct).ConfigureAwait(false);
                route = "x/player/wbi/playurl?" + query;
            }
            catch (Exception e) when (e is InvalidOperationException or HttpRequestException or JsonException) { }
        }
        var data = await ReadAsync(route, ct).ConfigureAwait(false);
        if (data.Flag("is_drm") || data.Number("drm_tech_type") > 0)
            throw new InvalidOperationException("该内容需要受保护的播放环境");
        if (data.Flag("is_preview") || data.Flag("preview"))
            throw new InvalidOperationException("当前账号只能试看，请使用有观看权限的账号");
        var dash = data.Field("dash");
        var duration = data.Number("timelength") is > 0 and var ms ? ms / 1000.0 : dash.Number("duration") ?? 0;
        // support_formats describes the video, while dash.video only contains URLs
        // granted to this session. Never discard a tier just because its URL is absent.
        var catalog = new Dictionary<int, PlaybackQuality>();
        void Add(int id, string label, JsonElement row = default)
        {
            if (id is <= 0 or > 127 || catalog.ContainsKey(id)) return;
            bool vip = row.Field("need_vip").ValueKind is JsonValueKind.Undefined or JsonValueKind.Null
                ? id is 112 or 116 or 120 or 125 or 126 or 127 : row.Flag("need_vip");
            catalog[id] = new(id, label.Length > 0 ? label : DefaultLabel(id), vip, row.Flag("need_login"));
        }
        foreach (var row in Rows(data, "support_formats"))
        {
            var label = row.Text("new_description");
            Add(row.Integer("quality") ?? 0, label.Length > 0 ? label : row.Text("description"), row);
        }
        var accepted = Rows(data, "accept_quality");
        var descriptions = Rows(data, "accept_description");
        for (int i = 0; i < accepted.Length; i++)
            if (int.TryParse(accepted[i].ToString(), out var id))
                Add(id, i < descriptions.Length && descriptions[i].ValueKind == JsonValueKind.String
                    ? descriptions[i].GetString()!.Trim() : "");
        string Label(int id) => catalog.GetValueOrDefault(id)?.Label ?? DefaultLabel(id);
        PlaybackQuality[] Menu() => catalog.Values.OrderByDescending(q => q.Id).ToArray();

        if (!mp4 && duration > 0)
        {
            var video = Tracks(dash, "video", Label);
            var audio = Tracks(dash, "audio", _ => "AAC");
            if (video.Length != 0 && (audio.Length != 0 || Rows(dash, "audio").Length == 0))
            {
                foreach (var track in video) Add(track.Id, track.Label);
                var selected = video.FirstOrDefault(v => v.Id <= qn) ?? video[^1];
                return new PlaybackStreams(duration, video, audio, [], selected.Id, selected.Label,
                    Menu());
            }
        }
        var files = Rows(data, "durl");
        if (files.Length == 1 && data.Text("format").StartsWith("mp4", StringComparison.OrdinalIgnoreCase))
        {
            var urls = MediaUrls(files[0], "url");
            if (urls.Length > 0)
            {
                var selected = data.Integer("quality") ?? 0;
                Add(selected, Label(selected));
                return new PlaybackStreams(duration, [], [], urls, selected, Label(selected), Menu());
            }
        }
        if (!mp4)
        {
            var fallback = await GetStreamsAsync(bvid, cid, epId, quality, true, ct).ConfigureAwait(false);
            foreach (var id in catalog.Keys.ToArray())
                if (!fallback.Qualities.Any(q => q.Id == id)) catalog[id] = catalog[id] with { DashOnly = true };
            foreach (var item in fallback.Qualities) catalog.TryAdd(item.Id, item);
            return fallback with { Qualities = Menu() };
        }
        throw new InvalidOperationException("没有可用的播放线路，请检查观看权限或稍后重试");
    }

    private static string DefaultLabel(int id) => id switch
    {
        127 => "8K 超高清", 126 => "杜比视界", 125 => "HDR 真彩", 120 => "4K 超高清",
        116 => "1080P 60帧", 112 => "1080P 高码率", 80 => "1080P 高清", 74 => "720P 60帧",
        64 => "720P 准高清", 32 => "480P 标清", 16 => "360P 流畅", 6 => "240P 极速", _ => $"画质 {id}"
    };

    private static PlaybackTrack[] Tracks(JsonElement dash, string kind, Func<int, string> label)
    {
        var tracks = new List<PlaybackTrack>();
        foreach (var row in Rows(dash, kind))
        {
            var id = row.Integer("id") ?? 0;
            var codec = row.Text("codecs");
            var family = codec.Split('.')[0];
            if (id <= 0 || (kind == "video" ? id > 127 || family is not ("avc1" or "av01" or "hev1" or "hvc1") : family != "mp4a")
                || codec.Length <= family.Length + 1 || !codec.All(c => char.IsAsciiLetterOrDigit(c) || c == '.')) continue;
            var urls = MediaUrls(row, "baseUrl");
            var segment = row.Field("SegmentBase");
            var init = segment.Text("Initialization");
            var index = segment.Text("indexRange");
            if (init.Length == 0) init = row.Field("segment_base").Text("initialization");
            if (index.Length == 0) index = row.Field("segment_base").Text("index_range");
            if (urls.Length == 0 || !ValidRange(init) || !ValidRange(index)) continue;
            tracks.Add(new PlaybackTrack(id, label(id), urls, codec, row.Integer("width") ?? 0,
                row.Integer("height") ?? 0, row.Integer("bandwidth") ?? 0, init, index));
        }
        return tracks.OrderByDescending(track => track.Bandwidth).DistinctBy(track => (track.Id, track.Codecs))
            .OrderByDescending(track => kind == "video" ? track.Id : track.Bandwidth).ToArray();
    }

    private static bool ValidRange(string range)
    {
        var parts = range.Split('-');
        return parts.Length == 2 &&
            int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var start) &&
            int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var end) &&
            start <= end && end < 16 * 1024 * 1024;
    }

    // Some manifests put a same-codec MCDN endpoint on this explicit HTTPS port.
    // Keep it as a backup for DASH byte ranges only. Never send account cookies here.
    public static bool IsMediaOrigin(Uri uri) =>
        uri.IsAbsoluteUri && uri.Scheme == Uri.UriSchemeHttps && uri.UserInfo.Length == 0 &&
        uri.HostNameType == UriHostNameType.Dns && (uri.IsDefaultPort
            ? uri.IdnHost.EndsWith(".bilivideo.com", StringComparison.OrdinalIgnoreCase) ||
              uri.IdnHost.EndsWith(".bilivideo.cn", StringComparison.OrdinalIgnoreCase)
            : uri.Port == 8082 && uri.IdnHost.EndsWith(".mcdn.bilivideo.cn", StringComparison.OrdinalIgnoreCase));

    private static string[] MediaUrls(JsonElement row, string primary)
    {
        var urls = new List<string>();
        void Add(string? url)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !IsMediaOrigin(uri) ||
                (primary != "baseUrl" && !uri.IsDefaultPort)) return;
            urls.Add(uri.AbsoluteUri);
        }
        Add(row.Text(primary));
        if (primary == "baseUrl") Add(row.Text("base_url"));
        foreach (var item in Rows(row, "backupUrl").Concat(Rows(row, "backup_url")))
            if (item.ValueKind == JsonValueKind.String) Add(item.GetString());
        return urls.Distinct(StringComparer.Ordinal).OrderBy(url => !new Uri(url).IsDefaultPort).ToArray();
    }
}
