/** Data for the "What works" report (rules in packages/types/src/youtube-report.ts). */
import { prisma, type Prisma } from "@catgpt/db";
import { buildReport, snapshotAge, type ReportVideo, type YoutubeReportAge, type YoutubeReportDto } from "@catgpt/types";
import { uploadsWhere } from "./uploads.js";

export interface MeasuredStats {
  views: number | null;
  likes: number | null;
  comments: number | null;
}

/** Keeps the first reading inside each age window; a missed window stays a gap. */
export async function takeSnapshot(uploadId: string, publishedAt: Date | null, stats: MeasuredStats, now = new Date()): Promise<void> {
  if (!publishedAt || stats.views === null) return;
  const age = snapshotAge(publishedAt, now);
  if (!age) return;
  await prisma.youtubeVideoSnapshot.createMany({ data: [{ uploadId, age, views: stats.views, likes: stats.likes, comments: stats.comments, takenAt: now }], skipDuplicates: true });
}

export async function viralReport(userId: string, age: YoutubeReportAge): Promise<YoutubeReportDto> {
  const published: Prisma.YoutubeUploadWhereInput = { AND: [uploadsWhere(userId), { status: "published", publishedAt: { not: null } }] };
  const [rows, total] = await Promise.all([
    prisma.youtubeUpload.findMany({
      where: { AND: [published, { snapshots: { some: { age } } }] },
      orderBy: { publishedAt: "desc" },
      take: 2000,
      include: { snapshots: { where: { age } } },
    }),
    prisma.youtubeUpload.count({ where: published }),
  ]);
  const daily = await prisma.youtubeDailyVideo.findMany({ where: { uploadId: { in: rows.map((r) => r.id) } }, select: { uploadId: true, niche: true, brief: true } });
  const dailyBy = new Map(daily.map((d) => [d.uploadId, d]));
  const videos = rows.map((r): ReportVideo => {
    const d = dailyBy.get(r.id);
    return {
      id: r.id,
      channelId: r.channelId ?? r.channelTitle,
      channelTitle: r.channelTitle,
      title: r.title,
      hook: (d?.brief as { hook?: string } | null)?.hook ?? null,
      niche: d?.niche ?? null,
      source: d ? "daily" : r.source === "clip" ? "creator" : r.origin === "agent" ? "agent" : "manual",
      durationSec: r.durationSec,
      publishedAt: r.publishedAt!,
      timezone: r.timezone,
      views: r.snapshots[0]!.views,
      url: r.youtubeUrl,
    };
  });
  return buildReport(videos, age, total - videos.length);
}

