using System.Globalization;
using System.Text.Json;

namespace NewBilibili.Core.Api;

public sealed record PlaybackQuality(int Id, string Label);
public sealed record PlaybackTrack(int Id, string Label, string[] Urls, string Codecs,
    int Width, int Height, int Bandwidth, string Init, string Index);
public sealed record PlaybackStreams(double Duration, PlaybackTrack[] Video, PlaybackTrack[] Audio,
    string[] Mp4, int Quality, string Label, PlaybackQuality[] Qualities);

public sealed partial class PlaybackApi
{
    public async Task<PlaybackStreams> GetStreamsAsync(string? bvid, long cid, long epId, int quality,
        bool mp4, CancellationToken ct)
    {
        if (epId <= 0 && !VideoParser.IsBvid(bvid)) throw new InvalidOperationException("视频编号无效");
        var endpoint = epId > 0 ? $"pgc/player/web/playurl?ep_id={epId}" : $"x/player/playurl?bvid={bvid}";
        var qn = quality is > 0 and <= 127 ? quality : 80;
        var format = mp4 ? "fnval=1&platform=html5" : "fnval=16&fourk=1";
        var data = await ReadAsync($"{endpoint}&cid={Id(cid)}&qn={qn}&fnver=0&{format}", ct).ConfigureAwait(false);
        if (data.Flag("is_drm") || data.Number("drm_tech_type") > 0)
            throw new InvalidOperationException("该内容需要受保护的播放环境");
        if (data.Flag("is_preview") || data.Flag("preview"))
            throw new InvalidOperationException("当前账号只能试看，请使用有观看权限的账号");
        var dash = data.Field("dash");
        var duration = data.Number("timelength") is > 0 and var ms ? ms / 1000.0 : dash.Number("duration") ?? 0;
        var formats = Rows(data, "support_formats").Where(row => row.Integer("quality") > 0)
            .Select(row => new PlaybackQuality(row.Integer("quality")!.Value, row.Text("new_description")))
            .Where(q => q.Label.Length > 0).DistinctBy(q => q.Id).ToArray();
        string Label(int id) => formats.FirstOrDefault(q => q.Id == id)?.Label ?? id switch
        {
            127 => "8K", 120 => "4K", 116 => "1080P 60帧", 112 => "1080P 高码率", 80 => "1080P",
            74 => "720P 60帧", 64 => "720P", 32 => "480P", 16 => "360P", _ => "标准"
        };

        if (!mp4 && duration > 0)
        {
            // Use only tracks returned for this account. The advertised quality list can include
            // higher tiers requiring login or membership that are absent from dash.video.
            var video = Tracks(dash, "video", Label);
            var audio = Tracks(dash, "audio", _ => "AAC");
            if (video.Length != 0 && (audio.Length != 0 || Rows(dash, "audio").Length == 0))
            {
                var selected = video.FirstOrDefault(v => v.Id <= qn) ?? video[^1];
                return new PlaybackStreams(duration, video, audio, [], selected.Id, selected.Label,
                    video.Select(v => new PlaybackQuality(v.Id, v.Label)).ToArray());
            }
        }
        var files = Rows(data, "durl");
        if (files.Length == 1 && data.Text("format").StartsWith("mp4", StringComparison.OrdinalIgnoreCase))
        {
            var urls = MediaUrls(files[0], "url");
            if (urls.Length > 0)
            {
                var selected = data.Integer("quality") ?? 0;
                return new PlaybackStreams(duration, [], [], urls, selected, Label(selected), formats);
            }
        }
        if (!mp4) return await GetStreamsAsync(bvid, cid, epId, quality, true, ct);
        throw new InvalidOperationException("没有可用的播放线路，请检查观看权限或稍后重试");
    }

    private static PlaybackTrack[] Tracks(JsonElement dash, string kind, Func<int, string> label)
    {
        var tracks = new List<PlaybackTrack>();
        foreach (var row in Rows(dash, kind))
        {
            var id = row.Integer("id") ?? 0;
            var codec = row.Text("codecs");
            if (id <= 0 || !codec.StartsWith(kind == "video" ? "avc1." : "mp4a.", StringComparison.Ordinal)
                || !codec.All(c => char.IsAsciiLetterOrDigit(c) || c == '.')) continue;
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
        return tracks.OrderByDescending(track => track.Bandwidth).DistinctBy(track => track.Id)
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

    private static string[] MediaUrls(JsonElement row, string primary)
    {
        var urls = new List<string>();
        void Add(string? url)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps ||
                !uri.IsDefaultPort || uri.UserInfo.Length > 0 || uri.HostNameType != UriHostNameType.Dns ||
                !(uri.IdnHost.EndsWith(".bilivideo.com", StringComparison.OrdinalIgnoreCase) ||
                  uri.IdnHost.EndsWith(".bilivideo.cn", StringComparison.OrdinalIgnoreCase))) return;
            urls.Add(uri.AbsoluteUri);
        }
        Add(row.Text(primary));
        if (primary == "baseUrl") Add(row.Text("base_url"));
        foreach (var item in Rows(row, "backupUrl").Concat(Rows(row, "backup_url")))
            if (item.ValueKind == JsonValueKind.String) Add(item.GetString());
        return urls.Distinct(StringComparer.Ordinal).ToArray();
    }
}
