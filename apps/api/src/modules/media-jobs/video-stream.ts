import fs from "node:fs";
import type { FastifyReply, FastifyRequest } from "fastify";

export function streamVideoFile(
  request: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
  contentType = "video/mp4",
  downloadFilename?: string,
) {
  if (!fs.existsSync(filePath)) {
    return reply.code(404).send({ error: "Video file not found." });
  }

  const stat = fs.statSync(filePath);
  const totalSize = stat.size;
  const rangeHeader = request.headers.range;

  reply.header("Accept-Ranges", "bytes");
  reply.header("Content-Type", contentType);
  if (downloadFilename) {
    reply.header("Content-Disposition", `attachment; filename="${downloadFilename}"`);
  }

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (!match) {
      return reply.code(416).header("Content-Range", `bytes */${totalSize}`).send();
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      return reply.code(416).header("Content-Range", `bytes */${totalSize}`).send();
    }
    const chunkSize = end - start + 1;
    reply.code(206);
    reply.header("Content-Range", `bytes ${start}-${end}/${totalSize}`);
    reply.header("Content-Length", chunkSize);
    return reply.send(fs.createReadStream(filePath, { start, end }));
  }

  reply.header("Content-Length", totalSize);
  return reply.send(fs.createReadStream(filePath));
}
