package com.hmdp.controller;

import com.hmdp.dto.Result;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class UploadControllerTest {
    private static final byte[] PNG = Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==");

    @TempDir
    Path directory;

    @Test
    void writesUploadedImageUnderConfiguredRootAndKeepsNormalDeleteWorking() throws Exception {
        UploadController uploads = new UploadController(directory.resolve("uploads").toString());
        Result uploaded = uploads.uploadImage(new MockMultipartFile("file", "menu.png", "image/png", PNG));
        assertTrue(uploaded.getSuccess());
        String storedPath = String.valueOf(uploaded.getData());
        assertTrue(storedPath.matches("/blogs/[0-9]{1,2}/[0-9]{1,2}/[a-f0-9-]{36}\\.png"));
        Path storedFile = directory.resolve("uploads" + storedPath);
        assertArrayEquals(PNG, Files.readAllBytes(storedFile));
        assertTrue(uploads.deleteBlogImg(storedPath).getSuccess());
        assertFalse(Files.exists(storedFile));
    }

    @Test
    void rejectsNonImageBytesAndTraversalOutsideUploadRoot() throws Exception {
        Path sentinel = Files.write(directory.resolve("keep.png"), PNG);
        UploadController uploads = new UploadController(directory.resolve("uploads").toString());
        Result uploaded = uploads.uploadImage(new MockMultipartFile(
                "file", "menu.png", "image/png", "<svg></svg>".getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        assertEquals(false, uploaded.getSuccess());
        assertEquals(false, uploads.deleteBlogImg("/blogs/../../keep.png").getSuccess());
        assertArrayEquals(PNG, Files.readAllBytes(sentinel));
    }
}
