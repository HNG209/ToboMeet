import {
  Injectable,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import * as path from "path";
import * as crypto from "crypto";
import { Room, RoomDocument } from "../rooms/schemas/room.schema";
import { User, UserDocument } from "../users/schemas/user.schema";
import { ChannelFile, ChannelFileDocument } from "./schemas/channel-file.schema";
import { UserPinnedFile, UserPinnedFileDocument } from "./schemas/user-pinned-file.schema";
import { R2StorageService } from "../r2-storage/r2-storage.service";
import { AppGateway } from "../core/gateways/app.gateway";
import { CreateFileMetaDto } from "./dto/channel-files.dto";
import type * as archiver from "archiver";
import { normalizeRole } from "../rooms/helpers/room-role.helper";

@Injectable()
export class ChannelFilesService {
  private readonly folderPrefix = "channel-files";

  constructor(
    @InjectModel(Room.name) private readonly roomModel: Model<RoomDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(ChannelFile.name)
    private readonly fileModel: Model<ChannelFileDocument>,
    @InjectModel(UserPinnedFile.name)
    private readonly userPinnedFileModel: Model<UserPinnedFileDocument>,
    private readonly r2StorageService: R2StorageService,
    private readonly appGateway: AppGateway,
  ) {}

  /**
   * Lấy danh sách tất cả userId đang hoạt động có quyền truy cập kênh (bao gồm người thao tác
   * để đồng bộ tức thì sang các thiết bị khác của chính họ).
   */
  private getChannelRecipientUserIds(room: RoomDocument, channel: any): string[] {
    const activeRoomMemberIds = new Set<string>(
      (room.members || [])
        .filter(
          (m) =>
            m.userId && m.status !== "removed" && m.status !== "left",
        )
        .map((m) => m.userId),
    );
    if (room.ownerId) {
      activeRoomMemberIds.add(room.ownerId);
    }

    if (channel?.isPrivate) {
      const channelMemberIds = new Set<string>();
      if (room.ownerId) channelMemberIds.add(room.ownerId);
      for (const cm of channel.members || []) {
        if (cm.userId && activeRoomMemberIds.has(cm.userId)) {
          channelMemberIds.add(cm.userId);
        }
      }
      return Array.from(channelMemberIds);
    }

    return Array.from(activeRoomMemberIds);
  }

  /**
   * Kiểm tra user có thuộc room & channel (bao gồm Private Channel check)
   */
  private async assertChannelAccess(
    userId: string,
    roomId: string,
    channelId: string,
  ): Promise<{ room: RoomDocument; channel: any }> {
    const room = await this.roomModel.findOne({
      _id: roomId,
      isDeleted: { $ne: true },
    });
    if (!room) {
      throw new NotFoundException("Phòng không tồn tại");
    }

    // Check room membership
    const isOwner = room.ownerId === userId;
    const roomMember = room.members?.find(
      (m) =>
        m.userId === userId &&
        m.status !== "removed" &&
        m.status !== "left",
    );

    if (!isOwner && !roomMember) {
      throw new ForbiddenException({
        success: false,
        message: "Bạn không phải là thành viên của phòng này.",
      });
    }

    // Check channel existence (chặn kênh đã bị xóa mềm)
    const channel = room.channels?.find(
      (c) => c._id?.toString() === channelId && c.isDeleted !== true,
    );
    if (!channel) {
      throw new NotFoundException("Kênh không tồn tại hoặc đã bị xóa");
    }

    // Private channel check
    if (channel.isPrivate && !isOwner) {
      const isChannelMember = channel.members?.some(
        (m) => m.userId === userId,
      );
      if (!isChannelMember) {
        throw new ForbiddenException({
          success: false,
          message: "Bạn không có quyền truy cập kênh riêng tư này.",
        });
      }
    }

    return { room, channel };
  }

  /**
   * Kiểm tra quyền quản lý file (Owner hoặc Admin/Phó nhóm)
   */
  private assertCanManageFiles(room: RoomDocument, channelId: string, userId: string): void {
    if (room.ownerId === userId) return;

    // 1. Kiểm tra vai trò cấp phòng (Room level)
    const member = room.members?.find(
      (m) =>
        m.userId === userId &&
        m.status !== "removed" &&
        m.status !== "left",
    );

    const isRoomAdmin = member && ["owner", "admin"].includes(normalizeRole(member.role));

    // 2. Kiểm tra vai trò cấp kênh (Channel level)
    const channel = room.channels?.find(
      (c) => c._id?.toString() === channelId && c.isDeleted !== true,
    );
    const channelMember = channel?.members?.find((m) => m.userId === userId);
    const isChannelAdmin = channelMember && normalizeRole(channelMember.role) === "admin";

    // Cho phép nếu là room admin HOẶC (kênh công khai và là channel admin)
    const isAllowed = isRoomAdmin || (channel?.isPrivate !== true && isChannelAdmin);

    if (!isAllowed) {
      throw new ForbiddenException({
        success: false,
        message: "You do not have permission to upload files.",
      });
    }
  }

  /**
   * Tạo Signed Upload URL (Owner / Admin)
   */
  async createSignedUploadUrl(
    userId: string,
    roomId: string,
    channelId: string,
    originalFileName: string,
  ) {
    const { room } = await this.assertChannelAccess(userId, roomId, channelId);
    this.assertCanManageFiles(room, channelId, userId);

    const now = new Date();
    const year = now.getFullYear().toString();
    const month = (now.getMonth() + 1).toString().padStart(2, "0");
    const uuid = crypto.randomUUID();
    const timestamp = Date.now();
    const ext = path.extname(originalFileName).toLowerCase();
    const uniqueFileName = `${uuid}-${timestamp}${ext}`;
    const filePath = `${this.folderPrefix}/${roomId}/${channelId}/${year}/${month}/${uniqueFileName}`;

    try {
      const { signedUrl, publicUrl, key } =
        await this.r2StorageService.createPresignedUploadUrl(filePath);

      return {
        signedUrl,
        publicUrl,
        storagePath: key,
      };
    } catch (error: any) {
      throw new BadRequestException(
        `Không thể tạo signed upload URL: ${error?.message || "Unknown error"}`,
      );
    }
  }

  /**
   * Lưu Metadata của File sau khi upload thành công (Owner / Admin)
   */
  async saveFileMeta(userId: string, dto: CreateFileMetaDto) {
    const { room, channel } = await this.assertChannelAccess(
      userId,
      dto.roomId,
      dto.channelId,
    );
    this.assertCanManageFiles(room, dto.channelId, userId);

    // Fetch user info for cache
    const user = await this.userModel
      .findOne({ supabaseId: userId })
      .lean()
      .exec();

    const newFile = await this.fileModel.create({
      roomId: dto.roomId,
      channelId: dto.channelId,
      uploadedBy: userId,
      uploadedByName: user?.displayName || user?.email || "Thành viên",
      fileName: dto.fileName,
      storagePath: dto.storagePath || "",
      publicUrl: dto.publicUrl || "",
      mimeType: dto.mimeType || (dto.isFolder ? "directory" : "application/octet-stream"),
      fileSize: dto.fileSize || 0,
      isFolder: dto.isFolder || false,
      parentFolderId: dto.parentFolderId || null,
      isDeleted: false,
    });

    const result = {
      ...newFile.toObject(),
      _id: newFile._id.toString(),
      isPinned: false,
    };

    // Phát sự kiện bất đồng bộ qua userId cho toàn bộ thành viên kênh (kể cả ngoài phòng & thiết bị khác)
    const recipientUserIds = this.getChannelRecipientUserIds(room, channel);
    this.appGateway.emitToUsersAsync(
      recipientUserIds,
      "channel_file_uploaded",
      {
        roomId: dto.roomId,
        channelId: dto.channelId,
        file: result,
      },
    );

    return result;
  }

  /**
   * Lấy danh sách file trong kênh (Mọi thành viên trong Kênh)
   */
  async getChannelFiles(userId: string, roomId: string, channelId: string) {
    await this.assertChannelAccess(userId, roomId, channelId);

    const files = await this.fileModel
      .find({
        roomId,
        channelId,
        isDeleted: { $ne: true },
      })
      .sort({ createdAt: -1 })
      .lean()
      .exec();

    // Lấy danh sách các tệp/thư mục được ghim của người dùng hiện tại trong kênh này
    const pins = await this.userPinnedFileModel
      .find({ userId, channelId })
      .lean()
      .exec();

    const pinMap = new Map<string, Date>();
    for (const pin of pins) {
      pinMap.set(pin.fileId.toString(), (pin as unknown as { createdAt: Date }).createdAt);
    }

    return files.map((file) => {
      const isPinned = pinMap.has(file._id.toString());
      return {
        ...file,
        isPinned,
        pinnedAt: isPinned ? pinMap.get(file._id.toString()) : undefined,
      };
    });
  }

  /**
   * Đổi tên file (Owner / Admin)
   */
  async renameFile(userId: string, fileId: string, newName: string) {
    const file = await this.fileModel.findById(fileId);
    if (!file || file.isDeleted) {
      throw new NotFoundException("Tệp không tồn tại");
    }

    const { room, channel } = await this.assertChannelAccess(
      userId,
      file.roomId,
      file.channelId,
    );
    this.assertCanManageFiles(room, file.channelId, userId);

    file.fileName = newName.trim();
    await file.save();

    const recipientUserIds = this.getChannelRecipientUserIds(room, channel);
    this.appGateway.emitToUsersAsync(
      recipientUserIds,
      "channel_file_renamed",
      {
        roomId: file.roomId,
        channelId: file.channelId,
        fileId: file._id.toString(),
        newName: file.fileName,
        updatedAt: (file as any).updatedAt || new Date().toISOString(),
      },
    );

    return file.toObject();
  }

  /**
   * Xóa file (Owner / Admin)
   */
  async deleteFile(userId: string, fileId: string) {
    const file = await this.fileModel.findById(fileId);
    if (!file || file.isDeleted) {
      throw new NotFoundException("Tệp không tồn tại");
    }

    const { room, channel } = await this.assertChannelAccess(
      userId,
      file.roomId,
      file.channelId,
    );
    this.assertCanManageFiles(room, file.channelId, userId);

    const deletedFileIds: string[] = [];
    await this.recursivelyDelete(file, deletedFileIds);

    // Gửi 1 sự kiện delta duy nhất chứa toàn bộ danh sách file/folder con đã bị xóa
    const recipientUserIds = this.getChannelRecipientUserIds(room, channel);
    this.appGateway.emitToUsersAsync(
      recipientUserIds,
      "channel_file_deleted",
      {
        roomId: file.roomId,
        channelId: file.channelId,
        fileId: file._id.toString(),
        deletedFileIds,
      },
    );

    return { success: true };
  }

  private async recursivelyDelete(
    file: ChannelFileDocument,
    deletedFileIds: string[],
  ) {
    file.isDeleted = true;
    await file.save();
    deletedFileIds.push(file._id.toString());

    if (!file.isFolder) {
      if (file.storagePath) {
        try {
          await this.r2StorageService.deleteObject(file.storagePath);
        } catch (err) {
          console.error(`Failed to remove file from R2 storage:`, err);
        }
      }
    } else {
      const children = await this.fileModel.find({
        parentFolderId: file._id.toString(),
        isDeleted: { $ne: true },
      });
      for (const child of children) {
        await this.recursivelyDelete(child, deletedFileIds);
      }
    }

    // Tự động xóa trạng thái ghim của tệp này (nếu có)
    await this.userPinnedFileModel.deleteMany({ fileId: file._id });
  }

  /**
   * Sinh Signed Download URL hết hạn trong 60 giây (Thành viên có quyền xem kênh)
   */
  async getDownloadUrl(userId: string, fileId: string, download?: boolean) {
    const file = await this.fileModel.findById(fileId);
    if (!file || file.isDeleted) {
      throw new NotFoundException("Tệp không tồn tại");
    }

    await this.assertChannelAccess(userId, file.roomId, file.channelId);

    let downloadName = file.fileName;
    if (download) {
      if (file.storagePath) {
        const ext = path.extname(file.storagePath); // e.g. ".png"
        if (ext && !downloadName.toLowerCase().endsWith(ext.toLowerCase())) {
          downloadName = `${downloadName}${ext}`;
        }
      }
    }

    try {
      const downloadUrl = await this.r2StorageService.createPresignedDownloadUrl(
        file.storagePath,
        60,
        download ? downloadName : undefined,
      );

      return { downloadUrl, fileName: downloadName };
    } catch {
      throw new BadRequestException("Không thể tạo liên kết tải xuống.");
    }
  }

  /**
   * Lấy thông tin thư mục và kiểm tra quyền truy cập tải xuống
   */
  async getFolderForDownload(userId: string, folderId: string) {
    const folder = await this.fileModel.findById(folderId);
    if (!folder || folder.isDeleted || !folder.isFolder) {
      throw new NotFoundException("Thư mục không tồn tại");
    }
    await this.assertChannelAccess(userId, folder.roomId, folder.channelId);
    return folder;
  }

  /**
   * Đóng gói đệ quy toàn bộ thư mục/file con vào archive (ZIP)
   */
  async archiveFolderContents(
    userId: string,
    folderId: string,
    currentPath: string,
    archive: archiver.Archiver,
  ) {
    const items = await this.fileModel.find({
      parentFolderId: folderId,
      isDeleted: { $ne: true },
    }).lean().exec();

    if (items.length === 0) {
      // Thư mục rỗng
      archive.append("", { name: currentPath });
      return;
    }

    for (const item of items) {
      const itemPath = `${currentPath}${item.fileName}`;
      if (item.isFolder) {
        await this.archiveFolderContents(userId, item._id.toString(), `${itemPath}/`, archive);
      } else {
        if (!item.storagePath) continue;
        try {
          const buffer = await this.r2StorageService.getObjectBuffer(item.storagePath);
          archive.append(buffer, { name: itemPath });
        } catch (err) {
          console.error(`Error downloading file ${item.fileName} from R2:`, err);
        }
      }
    }
  }

  /**
   * Ghim tệp hoặc thư mục (Tối đa 3 mục mỗi người dùng trên mỗi kênh)
   */
  async pinFile(userId: string, fileId: string) {
    const file = await this.fileModel.findById(fileId);
    if (!file || file.isDeleted) {
      throw new NotFoundException("Tệp không tồn tại");
    }

    await this.assertChannelAccess(userId, file.roomId, file.channelId);

    // Kiểm tra xem đã ghim tệp này chưa
    const existingPin = await this.userPinnedFileModel.findOne({
      userId,
      fileId: file._id,
    });
    if (existingPin) {
      return { success: true };
    }

    // Lấy tất cả pinned files của user trong kênh này để kiểm tra và đếm các tệp thực sự còn hoạt động
    const pins = await this.userPinnedFileModel.find({
      userId,
      channelId: file.channelId,
    });

    let activePinCount = 0;
    for (const pin of pins) {
      const targetFile = await this.fileModel.findById(pin.fileId);
      if (targetFile && !targetFile.isDeleted) {
        activePinCount++;
      } else {
        // Tự động dọn dẹp bản ghi ghim mồ côi/rác của tệp đã bị xóa hoặc không tồn tại
        await this.userPinnedFileModel.deleteOne({ _id: pin._id });
      }
    }

    if (activePinCount >= 3) {
      throw new BadRequestException("Bạn chỉ có thể ghim tối đa 3 tệp hoặc thư mục.");
    }

    // Tạo bản ghi ghim
    const createdPin = await this.userPinnedFileModel.create({
      userId,
      fileId: file._id,
      roomId: file.roomId,
      channelId: file.channelId,
    });

    // Ghim là trạng thái riêng của từng user -> chỉ đồng bộ bất đồng bộ qua userId tới các thiết bị của chính user đó
    this.appGateway.emitToUsersAsync([userId], "channel_file_pinned", {
      roomId: file.roomId,
      channelId: file.channelId,
      fileId: file._id.toString(),
      userId,
      isPinned: true,
      pinnedAt:
        (createdPin as unknown as { createdAt?: Date }).createdAt?.toISOString() ||
        new Date().toISOString(),
    });

    return { success: true };
  }

  /**
   * Bỏ ghim tệp hoặc thư mục
   */
  async unpinFile(userId: string, fileId: string) {
    const file = await this.fileModel.findById(fileId);
    if (!file || file.isDeleted) {
      throw new NotFoundException("Tệp không tồn tại");
    }

    await this.assertChannelAccess(userId, file.roomId, file.channelId);

    await this.userPinnedFileModel.deleteOne({
      userId,
      fileId: file._id,
    });

    // Đồng bộ bỏ ghim bất đồng bộ qua userId tới các thiết bị của chính user đó
    this.appGateway.emitToUsersAsync([userId], "channel_file_unpinned", {
      roomId: file.roomId,
      channelId: file.channelId,
      fileId: file._id.toString(),
      userId,
      isPinned: false,
    });

    return { success: true };
  }
}
