import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTenantAttributionSql, enumerateForeignKeyPaths, groupForeignKeyRows } from '../scripts/tahigo-tenant-attribution.mjs'

test('groups composite foreign-key columns in ordinal order', () => {
  const edges = groupForeignKeyRows([
    { child_schema: 'public', child_table: 'Child', child_column: 'parentB', ordinal_position: 2, constraint_name: 'Child_parent_fkey', parent_schema: 'public', parent_table: 'Parent', parent_column: 'keyB', delete_rule: 'CASCADE' },
    { child_schema: 'public', child_table: 'Child', child_column: 'parentA', ordinal_position: 1, constraint_name: 'Child_parent_fkey', parent_schema: 'public', parent_table: 'Parent', parent_column: 'keyA', delete_rule: 'CASCADE' },
    { child_schema: 'public', child_table: 'OtherChild', child_column: 'parentId', ordinal_position: 1, constraint_name: 'Child_parent_fkey', parent_schema: 'public', parent_table: 'Parent', parent_column: 'id', delete_rule: 'CASCADE' },
  ])
  assert.equal(edges.length, 2)
  const childEdge = edges.find(edge => edge.childTable === 'Child')
  const otherEdge = edges.find(edge => edge.childTable === 'OtherChild')
  assert.deepEqual(childEdge.columns.map(column => [column.childColumn, column.parentColumn]), [['parentA', 'keyA'], ['parentB', 'keyB']])
  assert.equal(otherEdge.columns.length, 1)
})

test('enumerates indirect FK paths and stops cycles', () => {
  const makeEdge = (parentTable, childTable, constraintName) => ({
    parentSchema: 'public', childSchema: 'public', parentTable, childTable, constraintName,
    columns: [{ parentColumn: 'id', childColumn: parentTable + 'Id', ordinalPosition: 1 }],
  })
  const graph = [
    makeEdge('Tenant', 'Subscription', 'Subscription_tenantId_fkey'),
    makeEdge('Subscription', 'Recharge', 'Recharge_subscriptionId_fkey'),
    makeEdge('Tenant', 'User', 'User_tenantId_fkey'),
    makeEdge('User', 'UserTenant', 'UserTenant_userId_fkey'),
    makeEdge('Tenant', 'UserTenant', 'UserTenant_tenantId_fkey'),
    makeEdge('Recharge', 'Subscription', 'Subscription_cycle_fkey'),
  ]
  const { pathsByTable, truncatedTables } = enumerateForeignKeyPaths(graph, 'Tenant')
  assert.equal(pathsByTable.get('Recharge').length, 1)
  assert.equal(pathsByTable.get('UserTenant').length, 2)
  assert.deepEqual(truncatedTables, [])
})

test('builds tenant-scoped UNION counts for alternate paths', () => {
  const makeEdge = (parentTable, childTable, constraintName, parentColumn, childColumn) => ({
    parentSchema: 'public', childSchema: 'public', parentTable, childTable, constraintName,
    columns: [{ parentColumn, childColumn, ordinalPosition: 1 }],
  })
  const paths = [
    [makeEdge('Tenant', 'UserTenant', 'direct_fk', 'id', 'tenantId')],
    [makeEdge('Tenant', 'User', 'user_fk', 'id', 'tenantId'), makeEdge('User', 'UserTenant', 'membership_fk', 'id', 'userId')],
  ]
  const sql = buildTenantAttributionSql('UserTenant', ['id'], paths)
  assert.match(sql, /UNION/)
  assert.match(sql, /tenant\."id" IN \(\$1, \$2\)/)
  assert.match(sql, /fk1\."tenantId" = tenant\."id"/)
  assert.match(sql, /fk2\."userId" = fk1\."id"/)
})

test('builds composite join predicates and uses ctid when no primary key exists', () => {
  const edge = { parentSchema: 'public', childSchema: 'public', parentTable: 'Parent', childTable: 'Child', constraintName: 'composite_fk',
    columns: [{ parentColumn: 'keyA', childColumn: 'parentA', ordinalPosition: 1 }, { parentColumn: 'keyB', childColumn: 'parentB', ordinalPosition: 2 }] }
  const sql = buildTenantAttributionSql('Child', [], [[edge]])
  assert.match(sql, /fk1\."parentA" = tenant\."keyA" AND fk1\."parentB" = tenant\."keyB"/)
  assert.match(sql, /fk1\.ctid::text/)
})