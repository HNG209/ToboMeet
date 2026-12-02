import {
  Controller,
  Post,
  Body,
  Req,
  UseGuards,
  BadRequestException,
} from "@nestjs/common";
import { CreateReportDto } from "./dto/create-report.dto";
import { CreateRoomReportDto } from "./dto/create-room-report.dto";
import { ReportsService } from "./reports.service";
import { SupabaseGuard } from "../core/guards/supabase.guard";
import { ThrottlerGuard, Throttle } from "nestjs-advanced-rate-limiter";
import { Request } from "express";
import * as path from "path";

interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    email: string;
  };
}

@Controller("reports")
@UseGuards(SupabaseGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Post()
  async createReport(
    @Body() dto: CreateReportDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const reporterId = req.user.id;
    const { reportedUserId, reason, description } = dto;

    if (!reportedUserId) {
      throw new BadRequestException("reportedUserId là bắt buộc");
    }

    if (!reason) {
      throw new BadRequestException("Lý do báo cáo là bắt buộc");
    }

    const validReasons = [
      "Spam",
      "Quấy rối",
      "Ngôn từ xúc phạm",
      "Chia sẻ nội dung không phù hợp",
      "Mạo danh",
      "Khác",
    ];

    if (!validReasons.includes(reason)) {
      throw new BadRequestException("Lý do báo cáo không hợp lệ");
    }

    if (reason === "Khác" && (!description || !description.trim())) {
      throw new BadRequestException(
        "Vui lòng nhập mô tả chi tiết khi chọn lý do 'Khác'",
      );
    }

    if (reporterId === reportedUserId) {
      throw new BadRequestException("Bạn không thể tự báo cáo chính mình");
    }

    return this.reportsService.createReport(reporterId, dto);
  }

  @Post("room")
  async createRoomReport(
    @Body() dto: CreateRoomReportDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const reporterId = req.user.id;
    const { roomId, reason, description } = dto;

    if (!roomId) {
      throw new BadRequestException("roomId là bắt buộc");
    }

    if (!reason) {
      throw new BadRequestException("Lý do báo cáo phòng là bắt buộc");
    }

    const validReasons = [
      "Quấy rối",
      "Spam",
      "Nội dung phản cảm",
      "Lừa đảo",
      "Chia sẻ thông tin sai sự thật",
      "Vi phạm bản quyền",
      "Khác",
    ];

    if (!validReasons.includes(reason)) {
      throw new BadRequestException("Lý do báo cáo không hợp lệ");
    }

    if (reason === "Khác" && (!description || !description.trim())) {
      throw new BadRequestException(
        "Vui lòng nhập mô tả chi tiết khi chọn lý do 'Khác'",
      );
    }

    return this.reportsService.createRoomReport(reporterId, dto);
  }

  @Post("evidence/signed-url")
  @UseGuards(ThrottlerGuard)
  @Throttle({ algorithm: "token-bucket", capacity: 20, refillRate: 2 })
  async createEvidenceSignedUploadUrl(
    @Body() body: { fileName: string; mimeType?: string },
  ) {
    if (!body || !body.fileName) {
      throw new BadRequestException("fileName là bắt buộc");
    }

    const mimeType = (body.mimeType || "").toLowerCase();
    const ext = path.extname(body.fileName).toLowerCase();

    const allowedExtensions = [
      ".pdf",
      ".doc",
      ".docx",
      ".xls",
      ".xlsx",
      ".ppt",
      ".pptx",
      ".txt",
      ".csv",
      ".zip",
      ".rar",
      ".7z",
      ".tar",
      ".gz",
      ".jpg",
      ".jpeg",
      ".png",
      ".webp",
      ".gif",
      ".bmp",
      ".svg",
      ".mp4",
      ".mov",
      ".avi",
      ".mkv",
      ".webm",
      ".mp3",
      ".wav",
      ".m4a",
      ".ogg",
    ];

    const allowedMimeTypes = [
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
      "image/gif",
      "image/bmp",
      "image/svg+xml",
      "application/pdf",
      "application/x-pdf",
      "application/acrobat",
      "applications/pdf",
      "text/pdf",
      "text/x-pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/zip",
      "application/x-zip-compressed",
      "application/x-rar-compressed",
      "application/x-7z-compressed",
      "application/octet-stream",
      "text/plain",
      "text/csv",
      "video/mp4",
      "video/quicktime",
      "video/x-msvideo",
      "video/webm",
      "video/x-matroska",
      "audio/mpeg",
      "audio/wav",
      "audio/mp3",
      "audio/mp4",
      "audio/m4a",
      "audio/x-m4a",
      "audio/ogg",
    ];

    const isExtensionAllowed = allowedExtensions.includes(ext);
    const isMimeTypeAllowed = allowedMimeTypes.includes(mimeType);

    if (!isExtensionAllowed && !isMimeTypeAllowed) {
      throw new BadRequestException(
        `Định dạng file không được hỗ trợ (${ext || mimeType}). Vui lòng tải lên file PDF, Word, Excel, PowerPoint, ZIP, RAR, Ảnh hoặc Video/Audio.`,
      );
    }

    return this.reportsService.createEvidenceSignedUploadUrl(body.fileName);
  }
}
