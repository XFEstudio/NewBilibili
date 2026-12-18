namespace NewBilibili.Core.Api;

// Published is a Unix timestamp. Duration and Progress are in seconds.
public sealed record Video(
    string Bvid, string Title, string Cover, long Mid, string Author, int Duration,
    long? Views = null, long? Danmaku = null, long? Published = null,
    bool Followed = false, int? Progress = null, string? Avatar = null, string? Category = null,
    int? Part = null, long? EpId = null);

public sealed record Creator(long Mid, string Name, string Avatar);
public sealed record Folder(long Id, string Title, int Count);
public sealed record Profile(bool LoggedIn, long Mid = 0, string Name = "", string Avatar = "", int Level = 0);
public sealed record Page<T>(IReadOnlyList<T> Items, string? Next = null);
