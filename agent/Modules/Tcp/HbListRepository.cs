using System.Globalization;
using Microsoft.Data.SqlClient;

namespace RboxAgent.Modules.Tcp
{
    /// <summary>TCP "Hasta listesi" için YBDB'deki bir yatak: yatan hasta (yoksa null), bölüm, yatak ve oda adı.</summary>
    public sealed record HbBedInfo(int YatakId, int? HastaId, string? HastaAdi, string? Bolum, string? YatakAdi, string? OdaAdi);

    /// <summary>Tüm yataklar ve odası olan bölüm adları (bölüm renk sırası için).</summary>
    public sealed record HbBedsSnapshot(List<HbBedInfo> Beds, List<string> Units, DateTime ReadAt);

    /// <summary>
    /// TCP "Hasta listesi" YBDB okuması — WPF HbListViewModel.RefreshPatientsAsync ile aynı sorgu, salt okunur.
    /// Yatan hasta: Hasta.CikisSaati boş (YBDB modülündeki "Dolu" kuralı); adı taburcu olmamış kabulden.
    /// </summary>
    public static class HbListRepository
    {
        private const string Sql =
            @"SELECT y.YatakId, ok.Adi AS BolumAdi, h.HastaId,
                     CASE WHEN hk.HastakabulId IS NULL THEN NULL
                          ELSE LTRIM(RTRIM(ISNULL(hk.Adi, '') + ' ' + ISNULL(hk.Soyadi, ''))) END AS HastaAdi,
                     y.Adi AS YatakAdi, o.Adi AS OdaAdi
              FROM Yatak AS y
              LEFT JOIN Oda AS o ON o.Id = y.OdaKodu
              LEFT JOIN OdaKategorileri AS ok ON ok.Id = o.BolumId
              OUTER APPLY (SELECT TOP 1 x.HastaId, x.HastakabulId FROM Hasta AS x
                           WHERE x.YatakId = y.YatakId AND x.CikisSaati IS NULL
                           ORDER BY x.HastaId DESC) AS h
              LEFT JOIN Hastakabul AS hk ON hk.HastakabulId = h.HastakabulId AND hk.TaburcuMU = 0;
              SELECT DISTINCT LTRIM(RTRIM(ok.Adi)) FROM Oda AS o
              INNER JOIN OdaKategorileri AS ok ON ok.Id = o.BolumId
              WHERE ok.Adi IS NOT NULL;";

        public static async Task<HbBedsSnapshot> ReadAsync(string connectionString, CancellationToken ct = default)
        {
            var beds = new List<HbBedInfo>();
            var units = new List<string>();
            await using var con = new SqlConnection(connectionString);
            await con.OpenAsync(ct);
            await using var cmd = new SqlCommand(Sql, con) { CommandTimeout = 15 };
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                if (r.IsDBNull(0)) continue;
                beds.Add(new HbBedInfo(
                    Convert.ToInt32(r.GetValue(0), CultureInfo.InvariantCulture),
                    r.IsDBNull(2) ? null : Convert.ToInt32(r.GetValue(2), CultureInfo.InvariantCulture),
                    r.IsDBNull(3) ? null : r.GetString(3),
                    r.IsDBNull(1) ? null : r.GetString(1).Trim(),
                    r.IsDBNull(4) ? null : Convert.ToString(r.GetValue(4), CultureInfo.InvariantCulture)?.Trim(),
                    r.IsDBNull(5) ? null : Convert.ToString(r.GetValue(5), CultureInfo.InvariantCulture)?.Trim()));
            }
            if (await r.NextResultAsync(ct))
                while (await r.ReadAsync(ct))
                    if (!r.IsDBNull(0) && r.GetString(0).Length > 0) units.Add(r.GetString(0));
            return new HbBedsSnapshot(beds, units, DateTime.Now);
        }
    }
}
