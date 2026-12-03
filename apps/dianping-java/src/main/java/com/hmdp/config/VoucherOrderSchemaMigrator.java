package com.hmdp.config;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

/**
 * Ensures existing MySQL volumes receive the seckill order uniqueness constraint and the domain
 * event outbox table.
 *
 * <p>{@code hmdp.sql} only runs when the data volume is first initialized, so an upgraded stack can
 * otherwise keep serving without the index. This migrator runs before the web server starts.</p>
 *
 * <p>Rolling instances are serialized with a MySQL advisory lock, and the bounded session
 * {@code lock_wait_timeout} prevents a DDL from queueing behind an unrelated metadata lock
 * forever. Both are scoped to one physical connection and restored/released in {@code finally}.</p>
 *
 * <p>The existing index is validated by shape, not merely by name: it must be NON_UNIQUE=0 with
 * exactly the ordered columns {@code user_id, voucher_id}. A same-named but wrong index fails
 * startup with an actionable message instead of being silently trusted or dropped.</p>
 */
@Slf4j
@Component
public class VoucherOrderSchemaMigrator implements InitializingBean {

    public static final String INDEX_NAME = "uk_voucher_order_user_voucher";
    public static final String OUTBOX_TABLE = "tb_domain_event_outbox";

    static final String ADVISORY_LOCK_NAME = "hmdp:migrate:voucher-order:v1";
    static final int ADVISORY_LOCK_TIMEOUT_SECONDS = 10;
    static final int DDL_LOCK_WAIT_TIMEOUT_SECONDS = 10;

    private static final String INDEX_COLUMNS_SQL =
            "SELECT seq_in_index, non_unique, column_name FROM information_schema.statistics "
                    + "WHERE table_schema = DATABASE() "
                    + "AND table_name = 'tb_voucher_order' "
                    + "AND index_name = ? "
                    + "ORDER BY seq_in_index";

    private static final String DUPLICATE_LOOKUP_SQL =
            "SELECT COUNT(*) FROM ("
                    + "SELECT 1 FROM tb_voucher_order "
                    + "GROUP BY user_id, voucher_id HAVING COUNT(*) > 1"
                    + ") duplicate_groups";

    private static final String ADD_INDEX_SQL =
            "ALTER TABLE tb_voucher_order ADD UNIQUE KEY " + INDEX_NAME
                    + " (user_id, voucher_id) USING BTREE";

    private static final String CREATE_OUTBOX_TABLE_SQL =
            "CREATE TABLE IF NOT EXISTS `" + OUTBOX_TABLE + "` ("
                    + "`event_id` varchar(64) NOT NULL,"
                    + "`routing_key` varchar(128) NOT NULL,"
                    + "`payload_json` mediumtext NOT NULL,"
                    + "`status` tinyint(1) NOT NULL DEFAULT 0,"
                    + "`attempts` int(11) NOT NULL DEFAULT 0,"
                    + "`next_attempt_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,"
                    + "`last_error` varchar(512) NULL DEFAULT NULL,"
                    + "`created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,"
                    + "`updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP "
                    + "ON UPDATE CURRENT_TIMESTAMP,"
                    + "PRIMARY KEY (`event_id`),"
                    + "KEY `idx_domain_event_outbox_pending` (`status`, `next_attempt_at`)"
                    + ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4";

    private final JdbcTemplate jdbcTemplate;

    @Autowired
    public VoucherOrderSchemaMigrator(DataSource dataSource) {
        this(new JdbcTemplate(dataSource));
    }

    VoucherOrderSchemaMigrator(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @Override
    public void afterPropertiesSet() {
        // All session-scoped statements (GET_LOCK, SET SESSION, DDL, RELEASE_LOCK) must run on the
        // same physical connection, so the whole migration goes through one ConnectionCallback.
        jdbcTemplate.execute((ConnectionCallback<Void>) connection -> {
            migrateWithLock(new ConnectionSchemaExecutor(connection));
            return null;
        });
    }

    void migrateWithLock(SchemaExecutor executor) {
        boolean locked = false;
        Integer originalLockWaitTimeout = null;
        try {
            Integer acquired = executor.acquireLock(ADVISORY_LOCK_NAME, ADVISORY_LOCK_TIMEOUT_SECONDS);
            if (acquired == null || acquired != 1) {
                throw new IllegalStateException(
                        "Could not acquire MySQL advisory lock " + ADVISORY_LOCK_NAME
                                + " within " + ADVISORY_LOCK_TIMEOUT_SECONDS
                                + "s; another instance is still migrating. Refusing to queue indefinitely.");
            }
            locked = true;
            originalLockWaitTimeout = executor.readLockWaitTimeout();
            executor.writeLockWaitTimeout(DDL_LOCK_WAIT_TIMEOUT_SECONDS);
            executor.ensureOutboxTable();
            executor.ensureRefundStockVersion();
            migrateIndex(executor);
            executor.ensureVoucherStatsIndex();
        } catch (SQLException e) {
            throw new IllegalStateException(
                    "Failed to migrate tb_voucher_order / " + OUTBOX_TABLE + " schema", e);
        } finally {
            if (originalLockWaitTimeout != null) {
                try {
                    executor.writeLockWaitTimeout(originalLockWaitTimeout);
                } catch (SQLException e) {
                    log.error("Failed to restore lock_wait_timeout to {}", originalLockWaitTimeout, e);
                }
            }
            if (locked) {
                try {
                    executor.releaseLock(ADVISORY_LOCK_NAME);
                } catch (SQLException e) {
                    log.error("Failed to release MySQL advisory lock {}", ADVISORY_LOCK_NAME, e);
                }
            }
        }
    }

    private void migrateIndex(SchemaExecutor executor) throws SQLException {
        List<IndexColumn> columns = executor.readIndexColumns(INDEX_NAME);
        if (!columns.isEmpty()) {
            validateIndexShape(columns);
            return;
        }
        int duplicateGroups = executor.countDuplicateGroups();
        if (duplicateGroups > 0) {
            throw new IllegalStateException(
                    "Cannot add unique index " + INDEX_NAME + " on tb_voucher_order: "
                            + duplicateGroups + " duplicate (user_id, voucher_id) group(s) exist. "
                            + "Resolve duplicates and restart the service.");
        }
        try {
            executor.addUniqueIndex();
            log.info("Added unique index {} on tb_voucher_order(user_id, voucher_id)", INDEX_NAME);
        } catch (SQLException e) {
            // Another instance may have won the race; re-check the actual shape before failing.
            List<IndexColumn> recheck = executor.readIndexColumns(INDEX_NAME);
            if (!recheck.isEmpty()) {
                validateIndexShape(recheck);
                log.info("Unique index {} was added concurrently", INDEX_NAME);
                return;
            }
            throw e;
        }
    }

    static void validateIndexShape(List<IndexColumn> columns) {
        if (!isValidUniqueComposite(columns)) {
            throw new IllegalStateException(
                    "Index " + INDEX_NAME + " on tb_voucher_order exists but is not a unique composite of "
                            + "(user_id, voucher_id). Actual shape: " + describeShape(columns)
                            + ". Drop and recreate it as UNIQUE KEY " + INDEX_NAME
                            + " (user_id, voucher_id); refusing to start with a wrong constraint.");
        }
    }

    private static boolean isValidUniqueComposite(List<IndexColumn> columns) {
        if (columns.size() != 2) {
            return false;
        }
        IndexColumn first = columns.get(0);
        IndexColumn second = columns.get(1);
        return first.sequence == 1
                && !first.nonUnique
                && "user_id".equalsIgnoreCase(first.columnName)
                && second.sequence == 2
                && !second.nonUnique
                && "voucher_id".equalsIgnoreCase(second.columnName);
    }

    private static String describeShape(List<IndexColumn> columns) {
        StringBuilder description = new StringBuilder("[");
        for (int index = 0; index < columns.size(); index++) {
            if (index > 0) {
                description.append(", ");
            }
            IndexColumn column = columns.get(index);
            description.append(column.sequence)
                    .append(':')
                    .append(column.columnName)
                    .append(column.nonUnique ? " (non-unique)" : " (unique)");
        }
        return description.append(']').toString();
    }

    /** One physical connection; all calls share its session state. */
    interface SchemaExecutor {
        Integer acquireLock(String name, int timeoutSeconds) throws SQLException;

        Integer readLockWaitTimeout() throws SQLException;

        void writeLockWaitTimeout(int seconds) throws SQLException;

        void ensureOutboxTable() throws SQLException;

        void ensureRefundStockVersion() throws SQLException;

        void ensureVoucherStatsIndex() throws SQLException;

        List<IndexColumn> readIndexColumns(String indexName) throws SQLException;

        int countDuplicateGroups() throws SQLException;

        void addUniqueIndex() throws SQLException;

        void releaseLock(String name) throws SQLException;
    }

    static final class IndexColumn {
        final int sequence;
        final boolean nonUnique;
        final String columnName;

        IndexColumn(int sequence, boolean nonUnique, String columnName) {
            this.sequence = sequence;
            this.nonUnique = nonUnique;
            this.columnName = columnName;
        }
    }

    static final class ConnectionSchemaExecutor implements SchemaExecutor {
        private final Connection connection;

        ConnectionSchemaExecutor(Connection connection) {
            this.connection = connection;
        }

        @Override
        public Integer acquireLock(String name, int timeoutSeconds) throws SQLException {
            try (PreparedStatement statement = connection.prepareStatement("SELECT GET_LOCK(?, ?)")) {
                statement.setString(1, name);
                statement.setInt(2, timeoutSeconds);
                return readSingleInteger(statement);
            }
        }

        @Override
        public Integer readLockWaitTimeout() throws SQLException {
            try (Statement statement = connection.createStatement();
                 ResultSet resultSet = statement.executeQuery("SELECT @@SESSION.lock_wait_timeout")) {
                return resultSet.next() ? resultSet.getInt(1) : null;
            }
        }

        @Override
        public void writeLockWaitTimeout(int seconds) throws SQLException {
            try (PreparedStatement statement = connection.prepareStatement("SET SESSION lock_wait_timeout = ?")) {
                statement.setInt(1, seconds);
                statement.execute();
            }
        }

        @Override
        public void ensureOutboxTable() throws SQLException {
            try (Statement statement = connection.createStatement()) {
                statement.execute(CREATE_OUTBOX_TABLE_SQL);
            }
        }

        @Override
        public void ensureRefundStockVersion() throws SQLException {
            try (Statement statement = connection.createStatement();
                 ResultSet column = statement.executeQuery(
                         "SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() "
                                 + "AND table_name = 'tb_seckill_voucher' AND column_name = 'refund_stock_version'")) {
                if (column.next()) {
                    return;
                }
            }
            try (Statement statement = connection.createStatement()) {
                statement.execute("ALTER TABLE tb_seckill_voucher "
                        + "ADD COLUMN refund_stock_version BIGINT NOT NULL DEFAULT 0");
            }
        }

        @Override
        public void ensureVoucherStatsIndex() throws SQLException {
            if (!readIndexColumns("idx_voucher_order_stats").isEmpty()) {
                return;
            }
            try (Statement statement = connection.createStatement()) {
                statement.execute("ALTER TABLE tb_voucher_order "
                        + "ADD KEY idx_voucher_order_stats (voucher_id, create_time)");
            }
        }

        @Override
        public List<IndexColumn> readIndexColumns(String indexName) throws SQLException {
            try (PreparedStatement statement = connection.prepareStatement(INDEX_COLUMNS_SQL)) {
                statement.setString(1, indexName);
                try (ResultSet resultSet = statement.executeQuery()) {
                    List<IndexColumn> columns = new ArrayList<>();
                    while (resultSet.next()) {
                        columns.add(new IndexColumn(
                                resultSet.getInt("seq_in_index"),
                                resultSet.getInt("non_unique") != 0,
                                resultSet.getString("column_name")
                        ));
                    }
                    return columns;
                }
            }
        }

        @Override
        public int countDuplicateGroups() throws SQLException {
            try (Statement statement = connection.createStatement();
                 ResultSet resultSet = statement.executeQuery(DUPLICATE_LOOKUP_SQL)) {
                return resultSet.next() ? resultSet.getInt(1) : 0;
            }
        }

        @Override
        public void addUniqueIndex() throws SQLException {
            try (Statement statement = connection.createStatement()) {
                statement.execute(ADD_INDEX_SQL);
            }
        }

        @Override
        public void releaseLock(String name) throws SQLException {
            try (PreparedStatement statement = connection.prepareStatement("SELECT RELEASE_LOCK(?)")) {
                statement.setString(1, name);
                readSingleInteger(statement);
            }
        }

        private static Integer readSingleInteger(PreparedStatement statement) throws SQLException {
            try (ResultSet resultSet = statement.executeQuery()) {
                if (!resultSet.next()) {
                    return null;
                }
                int value = resultSet.getInt(1);
                return resultSet.wasNull() ? null : value;
            }
        }
    }
}
