package com.hmdp.dto;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.hmdp.entity.Blog;
import com.hmdp.entity.BlogComments;
import com.hmdp.entity.Shop;
import com.hmdp.entity.ShopType;
import com.hmdp.entity.UserInfo;
import com.hmdp.entity.Voucher;
import com.hmdp.entity.VoucherOrder;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JavaLongSerializationTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void serializesShopSearchIdentifiersAsDecimalStrings() {
        JsonNode json = objectMapper.valueToTree(new Shop().setId(15L).setTypeId(2L));

        assertText(json, "id", "15");
        assertText(json, "typeId", "2");
    }

    @Test
    void serializesVoucherAndOrderIdentifiersAsDecimalStrings() {
        JsonNode voucher = objectMapper.valueToTree(new Voucher().setId(202L).setShopId(1L));
        assertText(voucher, "id", "202");
        assertText(voucher, "shopId", "1");

        JsonNode order = objectMapper.valueToTree(new VoucherOrder()
                .setId(661424660414840800L)
                .setUserId(2002L)
                .setVoucherId(202L));
        assertText(order, "id", "661424660414840800");
        assertText(order, "userId", "2002");
        assertText(order, "voucherId", "202");
    }

    @Test
    void serializesBlogAndCommentIdentifiersAsDecimalStrings() {
        JsonNode blog = objectMapper.valueToTree(new Blog()
                .setId(4L)
                .setShopId(1L)
                .setUserId(2L));
        assertText(blog, "id", "4");
        assertText(blog, "shopId", "1");
        assertText(blog, "userId", "2");

        JsonNode comment = objectMapper.valueToTree(new BlogComments()
                .setId(10L)
                .setUserId(2L)
                .setBlogId(4L)
                .setParentId(0L)
                .setAnswerId(3L));
        assertText(comment, "id", "10");
        assertText(comment, "userId", "2");
        assertText(comment, "blogId", "4");
        assertText(comment, "parentId", "0");
        assertText(comment, "answerId", "3");
    }

    @Test
    void serializesUserAndPrecheckIdentifiersAsDecimalStrings() {
        UserDTO userDto = new UserDTO();
        userDto.setId(2002L);
        JsonNode user = objectMapper.valueToTree(userDto);
        assertText(user, "id", "2002");

        SeckillPrecheckDTO precheck = new SeckillPrecheckDTO();
        precheck.setVoucherId(202L);
        precheck.setBeginTime(1763841600000L);
        JsonNode precheckJson = objectMapper.valueToTree(precheck);
        assertText(precheckJson, "voucherId", "202");
        // Epoch-millisecond instants are numbers by contract, not identifiers.
        assertTrue(precheckJson.get("beginTime").isNumber());
    }

    @Test
    void serializesUserInfoAndShopTypeIdentifiersAsDecimalStrings() {
        JsonNode info = objectMapper.valueToTree(new UserInfo().setUserId(2002L));
        assertText(info, "userId", "2002");

        JsonNode type = objectMapper.valueToTree(new ShopType().setId(1L).setName("美食"));
        assertText(type, "id", "1");
    }

    private static void assertText(JsonNode node, String field, String expected) {        assertTrue(node.get(field).isTextual(), field + " should serialize as a decimal string");
        assertEquals(expected, node.get(field).asText());
    }
}
