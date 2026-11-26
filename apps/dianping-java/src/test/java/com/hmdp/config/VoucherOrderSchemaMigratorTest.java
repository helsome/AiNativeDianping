package com.hmdp.config;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;

import com.hmdp.config.VoucherOrderSchemaMigrator.SchemaExecutor;

import java.sql.SQLException;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class VoucherOrderSchemaMigratorTest {

    private static final List<VoucherOrderSchemaMigrator.IndexColumn> VALID_SHAPE = Arrays.asList(
            new VoucherOrderSchemaMigrator.IndexColumn(1, false, "user_id"),
            new VoucherOrderSchemaMigrator.IndexColumn(2, false, "voucher_id")
    );

    @Test
    void advisoryLockNameFitsTheMySqlProtocolLimit() {
        assertTrue(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME.length() <= 64);
    }

    @Test
    void addsTheUniqueIndexWhenMissingAndThereAreNoDuplicates() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(Collections.emptyList());
        when(executor.countDuplicateGroups()).thenReturn(0);

        new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class))
                .migrateWithLock(executor);

        verify(executor).ensureOutboxTable();
        verify(executor).addUniqueIndex();
        verify(executor).writeLockWaitTimeout(VoucherOrderSchemaMigrator.DDL_LOCK_WAIT_TIMEOUT_SECONDS);
        verify(executor).writeLockWaitTimeout(300);
        verify(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);
    }

    @Test
    void skipsTheIndexMigrationWhenTheValidUniqueIndexExists() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(VALID_SHAPE);

        new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class))
                .migrateWithLock(executor);

        verify(executor).ensureOutboxTable();
        verify(executor, never()).countDuplicateGroups();
        verify(executor, never()).addUniqueIndex();
        verify(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);
    }

    @Test
    void refusesStartupWhenDuplicateOrdersExist() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(Collections.emptyList());
        when(executor.countDuplicateGroups()).thenReturn(2);

        IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        assertTrue(error.getMessage().contains("duplicate"));
        assertTrue(error.getMessage().contains(VoucherOrderSchemaMigrator.INDEX_NAME));
        verify(executor, never()).addUniqueIndex();
        verify(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);
    }

    @Test
    void rejectsAnIndexWithTheWrongColumnOrder() throws Exception {
        assertRejected(Arrays.asList(
                new VoucherOrderSchemaMigrator.IndexColumn(1, false, "voucher_id"),
                new VoucherOrderSchemaMigrator.IndexColumn(2, false, "user_id")
        ));
    }

    @Test
    void rejectsANonUniqueSameNameIndex() throws Exception {
        assertRejected(Arrays.asList(
                new VoucherOrderSchemaMigrator.IndexColumn(1, true, "user_id"),
                new VoucherOrderSchemaMigrator.IndexColumn(2, true, "voucher_id")
        ));
    }

    @Test
    void rejectsAnIndexWithExtraColumns() throws Exception {
        assertRejected(Arrays.asList(
                new VoucherOrderSchemaMigrator.IndexColumn(1, false, "user_id"),
                new VoucherOrderSchemaMigrator.IndexColumn(2, false, "voucher_id"),
                new VoucherOrderSchemaMigrator.IndexColumn(3, false, "id")
        ));
    }

    @Test
    void treatsAConcurrentIndexCreationAsIdempotent() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(Collections.emptyList(), VALID_SHAPE);
        when(executor.countDuplicateGroups()).thenReturn(0);
        doThrow(new SQLException("duplicate key name")).when(executor).addUniqueIndex();

        assertDoesNotThrow(
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        verify(executor).addUniqueIndex();
        verify(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);
    }

    @Test
    void failsWhenTheIndexCannotBeAddedAndIsStillAbsent() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(Collections.emptyList(), Collections.emptyList());
        when(executor.countDuplicateGroups()).thenReturn(0);
        doThrow(new SQLException("ddl failed")).when(executor).addUniqueIndex();

        assertThrows(
                IllegalStateException.class,
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        verify(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);
    }

    @Test
    void refusesToProceedWhenTheAdvisoryLockTimesOut() throws Exception {
        SchemaExecutor executor = mock(SchemaExecutor.class);
        when(executor.acquireLock(
                VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME,
                VoucherOrderSchemaMigrator.ADVISORY_LOCK_TIMEOUT_SECONDS)).thenReturn(0);

        IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        assertTrue(error.getMessage().contains("advisory lock"));
        verify(executor, never()).ensureOutboxTable();
        verify(executor, never()).writeLockWaitTimeout(anyInt());
        verify(executor, never()).releaseLock(anyString());
    }

    @Test
    void wrapsLockAcquisitionFailuresWithoutReleasing() throws Exception {
        SchemaExecutor executor = mock(SchemaExecutor.class);
        when(executor.acquireLock(anyString(), anyInt()))
                .thenThrow(new SQLException("advisory lock unavailable"));

        IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        assertTrue(error.getCause() instanceof SQLException);
        verify(executor, never()).releaseLock(anyString());
    }

    @Test
    void restoresTheWaitTimeoutAndReleasesEvenWhenRestoreFails() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(VALID_SHAPE);
        doNothing()
                .doThrow(new SQLException("restore failed"))
                .when(executor).writeLockWaitTimeout(anyInt());

        assertDoesNotThrow(
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        verify(executor).writeLockWaitTimeout(VoucherOrderSchemaMigrator.DDL_LOCK_WAIT_TIMEOUT_SECONDS);
        verify(executor).writeLockWaitTimeout(300);
        verify(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);
    }

    @Test
    void doesNotMaskAMigrationFailureWhenReleasingTheLockFails() throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME))
                .thenReturn(Collections.emptyList());
        when(executor.countDuplicateGroups()).thenReturn(1);
        doThrow(new SQLException("release failed"))
                .when(executor).releaseLock(VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME);

        IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        assertTrue(error.getMessage().contains("duplicate"));
    }

    @Test
    void afterPropertiesSetRunsTheMigrationInsideOneConnectionCallback() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.execute(any(ConnectionCallback.class))).thenReturn(null);

        new VoucherOrderSchemaMigrator(jdbc).afterPropertiesSet();

        verify(jdbc).execute(any(ConnectionCallback.class));
    }

    private static void assertRejected(List<VoucherOrderSchemaMigrator.IndexColumn> shape) throws Exception {
        SchemaExecutor executor = lockedExecutor();
        when(executor.readIndexColumns(VoucherOrderSchemaMigrator.INDEX_NAME)).thenReturn(shape);

        IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> new VoucherOrderSchemaMigrator(mock(JdbcTemplate.class)).migrateWithLock(executor));

        assertTrue(error.getMessage().contains("not a unique composite"));
        assertTrue(error.getMessage().contains("Actual shape"));
        verify(executor, never()).addUniqueIndex();
    }

    private static SchemaExecutor lockedExecutor() throws SQLException {
        SchemaExecutor executor = mock(SchemaExecutor.class);
        when(executor.acquireLock(
                VoucherOrderSchemaMigrator.ADVISORY_LOCK_NAME,
                VoucherOrderSchemaMigrator.ADVISORY_LOCK_TIMEOUT_SECONDS)).thenReturn(1);
        when(executor.readLockWaitTimeout()).thenReturn(300);
        return executor;
    }
}
