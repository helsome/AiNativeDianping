package com.hmdp.utils;

import lombok.extern.slf4j.Slf4j;

import javax.mail.*;
import javax.mail.internet.InternetAddress;
import javax.mail.internet.MimeMessage;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Properties;

@Slf4j
public class MailUtils {
    // 发送 email 验证码；未配置 SMTP 环境变量时降级为日志输出（方便本地与测试环境运行）
    public static void sendtoMail(String email, String code) throws MessagingException {
        String mailUser = System.getenv("HMDP_MAIL_USER");
        String mailPass = System.getenv("HMDP_MAIL_PASS");
        String mailHost = System.getenv().getOrDefault("HMDP_MAIL_HOST", "smtp.qq.com");
        String mailPort = System.getenv().getOrDefault("HMDP_MAIL_PORT", "587");

        if (mailUser == null || mailUser.trim().isEmpty() || mailPass == null || mailPass.trim().isEmpty()) {
            log.warn("[DEV-MODE] SMTP 未配置 (HMDP_MAIL_USER / HMDP_MAIL_PASS)，跳过真实发信。目标={}，验证码={}", email, code);
            return;
        }

        Properties props = new Properties();
        props.put("mail.smtp.auth", "true");
        props.put("mail.smtp.host", mailHost);
        props.put("mail.smtp.port", mailPort);
        props.put("mail.user", mailUser);
        props.put("mail.password", mailPass);

        Authenticator authenticator = new Authenticator() {
            protected PasswordAuthentication getPasswordAuthentication() {
                String userName = props.getProperty("mail.user");
                String password = props.getProperty("mail.password");
                return new PasswordAuthentication(userName, password);
            }
        };
        Session mailSession = Session.getInstance(props, authenticator);
        MimeMessage message = new MimeMessage(mailSession);
        InternetAddress form = new InternetAddress(props.getProperty("mail.user"));
        message.setFrom(form);
        InternetAddress to = new InternetAddress(email);
        message.setRecipient(MimeMessage.RecipientType.TO, to);
        message.setSubject("验证码");
        message.setContent("尊敬的用户:你好!\n注册验证码为:" + code + "(有效期为两分钟,请勿告知他人)", "text/html;charset=UTF-8");
        Transport.send(message);
    }

    //用来产生一个验证码的逻辑代码
    public static String achieveCode() {  //由于数字 1 、 0 和字母 O 、l 有时分不清楚，所以，没有数字 1 、 0
        String[] beforeShuffle = new String[]{"2", "3", "4", "5", "6", "7", "8", "9", "A", "B", "C", "D", "E", "F",
                "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z", "a",
                "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v",
                "w", "x", "y", "z"};
        List<String> list = Arrays.asList(beforeShuffle);//将String转换为List
        Collections.shuffle(list);  //因为要打乱顺序，所以才把String转为list，因为集合里面才有shuffle
        StringBuilder sb = new StringBuilder();
        for (String s : beforeShuffle) {
            sb.append(s); //将集合转化为字符串
        }
        return sb.substring(3, 8);
    }
}
