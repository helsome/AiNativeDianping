SET NAMES utf8mb4;
USE hmdp;

ALTER TABLE tb_user
  MODIFY COLUMN phone varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL
  COMMENT '手机号或邮箱登录标识';

INSERT IGNORE INTO tb_user
  (id, phone, password, nick_name, icon, create_time, update_time)
VALUES
  (2001, 'demo.publisher@dianping.local', '', '运河探店主理人', '/imgs/icons/kkjtbcr.jpg', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (2002, '13800138000', '', '周末觅食搭子', '/imgs/icons/user5-icon.png', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (2003, 'demo.merchant@dianping.local', '', '大关商圈店长', '/imgs/blogs/blog1.jpg', UTC_TIMESTAMP(), UTC_TIMESTAMP());

INSERT IGNORE INTO tb_shop
  (id, name, type_id, images, area, address, x, y, avg_price, sold, comments, score, open_hours, create_time, update_time)
VALUES
  (101, '运河里杭帮菜', 1, '/imgs/shop/101.jpg', '运河上街', '台州路18号', 120.150120, 30.334100, 96, 1820, 428, 48, '10:30-21:30', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (102, '拱宸桥造型研究所', 3, '/imgs/shop/102.jpg', '拱宸桥', '桥弄街8号', 120.148810, 30.335020, 168, 960, 215, 47, '10:00-22:00', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (103, '运河力量训练馆', 4, '/imgs/shop/103.jpg', '运河上街', '金华路66号', 120.151230, 30.333580, 128, 730, 186, 46, '07:00-23:00', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (104, '大关松弛足道', 5, '/imgs/shop/104.jpg', '大关', '香积寺路199号', 120.147920, 30.332760, 118, 1120, 301, 45, '11:00-02:00', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (105, '小河公园亲子工坊', 7, '/imgs/shop/105.jpg', '小河公园', '小河直街12号', 120.152030, 30.336210, 88, 640, 159, 49, '09:00-20:00', UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (106, '桥西精酿客厅', 8, '/imgs/shop/106.jpg', '桥西历史街区', '桥西直街31号', 120.146880, 30.334720, 138, 890, 267, 47, '17:00-02:00', UTC_TIMESTAMP(), UTC_TIMESTAMP());

INSERT IGNORE INTO tb_blog
  (id, shop_id, user_id, title, images, content, liked, comments, create_time, update_time)
VALUES
  (101, 101, 2001, '运河边这桌杭帮菜，适合四人慢慢吃', '/imgs/blogs/wave0-food.jpg', '从地铁口步行约八分钟。东坡肉甜度克制，龙井虾仁清爽；周末晚餐建议提前排号。人均约九十六元，靠窗位能看到运河夜景。', 28, 2, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (102, 105, 2002, '雨天也能玩的亲子手作工坊', '/imgs/blogs/wave0-family.jpg', '老师会按年龄拆分材料包，三岁小朋友也能完成。工作台间距宽，推车可进；停车信息现场未明确，建议公共交通。', 16, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (103, 106, 2001, '桥西精酿的无酒精选项也很认真', '/imgs/blogs/wave0-bar.jpg', '除了当季精酿，还有两款无酒精啤酒和热苹果汁。音乐不吵，适合聊天；厨房最后点单时间是晚上十一点。', 35, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP());

INSERT IGNORE INTO tb_blog_comments
  (id, user_id, blog_id, parent_id, answer_id, content, liked, status, create_time, update_time)
VALUES
  (101, 2002, 101, 0, 0, '周六六点到店排了二十分钟，口味和描述一致。', 3, 0, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (102, 2003, 101, 101, 101, '工作日午市通常不用排队，欢迎来尝尝。', 1, 0, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (103, 2001, 102, 0, 0, '材料是否含坚果需要到店再确认。', 2, 0, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (104, 2002, 103, 0, 0, '无酒精小麦款很适合开车来的朋友。', 4, 0, UTC_TIMESTAMP(), UTC_TIMESTAMP());

INSERT INTO tb_follow (user_id, follow_user_id, create_time)
SELECT 2002, 2001, UTC_TIMESTAMP()
WHERE NOT EXISTS (
  SELECT 1 FROM tb_follow WHERE user_id = 2002 AND follow_user_id = 2001
);

INSERT IGNORE INTO tb_voucher
  (id, shop_id, title, sub_title, rules, pay_value, actual_value, type, status, create_time, update_time)
VALUES
  (201, 101, '100元杭帮菜代金券', '全时段可用', '每桌限用一张；不可兑换现金', 8800, 10000, 0, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (202, 101, '限时秒杀50元券', '演示环境有效秒杀券', '每人限购一张；不可兑换现金', 2990, 5000, 1, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (203, 105, '明日亲子工坊秒杀券', '用于验证未开始时间窗', '每人限购一张', 3900, 6000, 1, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP()),
  (204, 106, '已结束精酿秒杀券', '用于验证已结束时间窗', '每人限购一张', 1900, 3000, 1, 3, UTC_TIMESTAMP(), UTC_TIMESTAMP());

INSERT IGNORE INTO tb_seckill_voucher
  (voucher_id, stock, create_time, begin_time, end_time, update_time)
VALUES
  (202, 5, UTC_TIMESTAMP(), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY), UTC_TIMESTAMP()),
  (203, 3, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 DAY), UTC_TIMESTAMP()),
  (204, 2, UTC_TIMESTAMP(), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY), UTC_TIMESTAMP());

-- Verification fixture, not evidence that a payment/redemption journey ran.
-- Uses an ordinary voucher so seckill stock and one-user-one-voucher checks stay independent.
INSERT IGNORE INTO tb_voucher_order
  (id, user_id, voucher_id, pay_type, status, create_time, pay_time, use_time)
VALUES
  (900001, 2001, 201, 1, 3, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY));
