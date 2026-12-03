package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.utils.SystemConstants;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.UUID;
import java.util.regex.Pattern;

@RestController
@RequestMapping("upload")
public class UploadController {
    private static final long MAX_BYTES = 4L * 1024L * 1024L;
    private static final Pattern UPLOAD_NAME = Pattern.compile(
            "/blogs/[0-9]{1,2}/[0-9]{1,2}/[a-f0-9-]{36}\\.(?:jpe?g|png|webp)",
            Pattern.CASE_INSENSITIVE);

    private final Path uploadDirectory;

    public UploadController(@Value("${HMDP_IMAGE_UPLOAD_DIR:}") String configuredDirectory) {
        this.uploadDirectory = Paths.get(configuredDirectory.isEmpty()
                ? SystemConstants.IMAGE_UPLOAD_DIR : configuredDirectory).toAbsolutePath().normalize();
    }

    @PostMapping("blog")
    public Result uploadImage(@RequestParam("file") MultipartFile image) throws IOException {
        if (image.isEmpty() || image.getSize() > MAX_BYTES) {
            return Result.fail("图片为空或超过 4 MB");
        }
        String extension = imageExtension(image);
        if (extension == null) {
            return Result.fail("仅支持 JPEG、PNG 或 WebP 图片");
        }

        String name = UUID.randomUUID().toString();
        int hash = name.hashCode();
        Path directory = uploadDirectory.resolve("blogs")
                .resolve(String.valueOf(hash & 0xF)).resolve(String.valueOf((hash >> 4) & 0xF));
        Files.createDirectories(directory);
        Path realDirectory = directory.toRealPath();
        if (!realDirectory.startsWith(uploadDirectory.toRealPath())) {
            return Result.fail("无效图片目录");
        }
        Path destination = realDirectory.resolve(name + "." + extension);
        try (InputStream input = image.getInputStream()) {
            Files.copy(input, destination);
        }
        return Result.ok("/blogs/" + (hash & 0xF) + "/" + ((hash >> 4) & 0xF)
                + "/" + destination.getFileName());
    }

    @GetMapping("/blog/delete")
    public Result deleteBlogImg(@RequestParam("name") String filename) throws IOException {
        if (!UPLOAD_NAME.matcher(filename).matches()) {
            return Result.fail("错误的文件名称");
        }
        Path file = uploadDirectory.resolve(filename.substring(1)).normalize();
        if (!Files.exists(file, LinkOption.NOFOLLOW_LINKS)) {
            return Result.ok();
        }
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                || !file.toRealPath().startsWith(uploadDirectory.toRealPath())) {
            return Result.fail("错误的文件名称");
        }
        Files.deleteIfExists(file);
        return Result.ok();
    }

    private static String imageExtension(MultipartFile file) throws IOException {
        byte[] header = new byte[12];
        int filled = 0;
        try (InputStream input = file.getInputStream()) {
            while (filled < header.length) {
                int bytesRead = input.read(header, filled, header.length - filled);
                if (bytesRead < 0) {
                    break;
                }
                filled += bytesRead;
            }
        }
        if (filled < header.length) {
            return null;
        }
        if ((header[0] & 0xff) == 0xff && (header[1] & 0xff) == 0xd8 && (header[2] & 0xff) == 0xff) {
            return "jpg";
        }
        if ((header[0] & 0xff) == 0x89 && header[1] == 'P' && header[2] == 'N'
                && header[3] == 'G' && header[4] == 13 && header[5] == 10
                && header[6] == 26 && header[7] == 10) {
            return "png";
        }
        if (header[0] == 'R' && header[1] == 'I' && header[2] == 'F' && header[3] == 'F'
                && header[8] == 'W' && header[9] == 'E' && header[10] == 'B' && header[11] == 'P') {
            return "webp";
        }
        return null;
    }
}
