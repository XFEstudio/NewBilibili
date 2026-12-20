using System.Globalization;

namespace NewBilibili.Core.Api;

public sealed partial class ExploreApi
{
    private sealed record Collection(long Id, string Kind, string Title, string Cover, int Count, string Description);

    private async Task<Page<Collection>> CollectionsAsync(long mid, int page, CancellationToken ct)
    {
        const int size = 20;
        var data = await ReadAsync(Api + $"x/polymer/web-space/seasons_series_list?mid={mid}&page_num={page}&page_size={size}", ct);
        var lists = data.Field("items_lists");
        if (lists.ValueKind != System.Text.Json.JsonValueKind.Object) throw BiliJson.InvalidResponse();
        var result = new List<Collection>();
        foreach (var (key, field, kind) in new[] { ("seasons_list", "season_id", "collection"), ("series_list", "series_id", "series") })
        {
            foreach (var item in List(lists, key))
            {
                var meta = item.Field("meta");
                var id = meta.Number(field) ?? 0;
                var title = First(meta, "title", "name");
                if (meta.Number("mid") is long owner && owner != mid || id <= 0 || title.Length == 0) continue;
                var cover = meta.Image("cover");
                if (cover.Length == 0) cover = List(item, "archives").FirstOrDefault().Image("pic");
                result.Add(new(id, kind, title, cover, meta.Integer("total") ?? 0, meta.Text("description")));
            }
        }
        var total = lists.Field("page").Integer("total");
        return new(result.DistinctBy(c => (c.Id, c.Kind)).ToArray(),
            Next(page, total.HasValue ? page * size < total : result.Count >= size));
    }

    private async Task<Page<Video>> CollectionVideosAsync(long mid, string? key, bool series, int page, CancellationToken ct)
    {
        if (!long.TryParse(key, NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0) throw new ArgumentException();
        const int size = 30;
        var path = series ? $"x/series/archives?mid={mid}&series_id={id}&pn={page}&ps={size}&sort=asc" :
            $"x/polymer/web-space/seasons_archives_list?mid={mid}&season_id={id}&page_num={page}&page_size={size}";
        var data = await ReadAsync(Api + path, ct);
        if (data.Field("meta").Number("mid") is long owner && owner != mid) throw BiliJson.InvalidResponse();
        var rows = data.Rows("archives");
        var videos = VideoParser.Parse(rows, row =>
        {
            var stat = row.Field("stat");
            return new Video(row.Text("bvid"), row.Text("title"), row.Image("pic"), mid, "UID " + mid,
                row.Seconds(), stat.Count("view"), stat.Count("danmaku"), row.Number("pubdate"));
        });
        var pageInfo = data.Field("page");
        var total = pageInfo.Integer("total") ?? pageInfo.Integer("count") ?? data.Field("meta").Integer("total");
        return new(videos, Next(page, rows.Length > 0 && (total.HasValue ? page * size < total : rows.Length == size)));
    }
}
