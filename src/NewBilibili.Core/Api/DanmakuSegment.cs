using System.Text;

namespace NewBilibili.Core.Api;

/// <summary>Reads the text-only subset of DmSegMobileReply and DanmakuElem.</summary>
internal static class DanmakuSegment
{
    public static IReadOnlyList<DanmakuItem> Parse(ReadOnlySpan<byte> bytes)
    {
        var items = new List<DanmakuItem>();
        var reply = new Reader(bytes);
        while (reply.Read(out var field))
        {
            if (field != 1 || reply.Bytes.IsEmpty) continue;
            var item = ReadItem(reply.Bytes);
            if (item is null) continue;
            if (items.Count == 10_000) throw BiliJson.InvalidResponse();
            items.Add(item);
        }
        items.Sort((a, b) => a.Progress.CompareTo(b.Progress));
        return items;
    }

    private static DanmakuItem? ReadItem(ReadOnlySpan<byte> bytes)
    {
        var element = new Reader(bytes);
        ulong id = 0, progress = 0, mode = 0, color = 0, fontSize = 25;
        string? text = null;
        while (element.Read(out var field))
        {
            switch (field)
            {
                case 1: id = element.Number; break;
                case 12 when id == 0 && element.Bytes.Length is > 0 and <= 19:
                    ulong.TryParse(element.Bytes, out id);
                    break;
                case 2: progress = element.Number; break;
                case 3: mode = element.Number; break;
                case 4 when element.Number is >= 12 and <= 64: fontSize = element.Number; break;
                case 5: color = element.Number; break;
                case 7 when element.Bytes.Length is > 0 and <= 512:
                    text = Encoding.UTF8.GetString(element.Bytes).Trim();
                    break;
            }
        }
        if (mode is < 1 or > 6 || progress > int.MaxValue || color > 0xffffff ||
            string.IsNullOrEmpty(text) || text.Any(char.IsControl)) return null;
        return new((int)progress, (int)mode, (int)color, text, (int)fontSize,
            id is > 0 and <= long.MaxValue ? id.ToString(System.Globalization.CultureInfo.InvariantCulture) : null);
    }

    // Bound every field by its parent slice. Unknown extensions are skipped by wire type.
    private ref struct Reader(ReadOnlySpan<byte> data)
    {
        private ReadOnlySpan<byte> _data = data;
        public ReadOnlySpan<byte> Bytes { get; private set; }
        public ulong Number { get; private set; }

        public bool Read(out int field)
        {
            field = 0;
            if (_data.IsEmpty) return false;
            var tag = Varint();
            if (tag is < 8 or > uint.MaxValue) throw BiliJson.InvalidResponse();
            field = (int)(tag >> 3);
            Bytes = default;
            Number = 0;
            switch (tag & 7)
            {
                case 0: Number = Varint(); break;
                case 1: Take(8); break;
                case 2: Bytes = Take(Varint()); break;
                case 5: Take(4); break;
                default: throw BiliJson.InvalidResponse();
            }
            return true;
        }

        private ReadOnlySpan<byte> Take(ulong length)
        {
            if (length > (ulong)_data.Length) throw BiliJson.InvalidResponse();
            var result = _data[..(int)length];
            _data = _data[(int)length..];
            return result;
        }

        private ulong Varint()
        {
            ulong n = 0;
            for (var shift = 0; shift <= 63; shift += 7)
            {
                if (_data.IsEmpty) throw BiliJson.InvalidResponse();
                var b = _data[0];
                _data = _data[1..];
                if (shift == 63 && b > 1) throw BiliJson.InvalidResponse();
                n |= (ulong)(b & 127) << shift;
                if ((b & 128) == 0) return n;
            }
            throw BiliJson.InvalidResponse();
        }
    }
}
