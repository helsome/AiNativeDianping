package com.hmdp.config;

import org.springframework.beans.factory.InitializingBean;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

@Component
public class BlogCommentSchemaMigrator implements InitializingBean {
    private static final int DUPLICATE_COLUMN = 1060;

    private final JdbcTemplate jdbc;

    public BlogCommentSchemaMigrator(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void afterPropertiesSet() {
        jdbc.execute((ConnectionCallback<Void>) connection -> {
            try (Statement statement = connection.createStatement()) {
                statement.setQueryTimeout(10);
                try (ResultSet columns = statement.executeQuery(
                        "SHOW COLUMNS FROM tb_blog_comments WHERE Field = 'merchant_reply'")) {
                    if (columns.next()) {
                        return null;
                    }
                }
                try {
                    statement.execute("ALTER TABLE tb_blog_comments "
                            + "ADD COLUMN merchant_reply BOOLEAN NOT NULL DEFAULT FALSE");
                } catch (SQLException error) {
                    if (error.getErrorCode() != DUPLICATE_COLUMN) {
                        throw error;
                    }
                }
            }
            return null;
        });
    }
}
