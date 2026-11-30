-- +goose Up
CREATE TABLE authz_roles (
    id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    tenant text NOT NULL,
    name text NOT NULL,
    code text NOT NULL DEFAULT '',
    description text NOT NULL
);
CREATE UNIQUE INDEX authz_roles_tenant_name_unique ON authz_roles (tenant, name) WHERE name <> '';
CREATE UNIQUE INDEX authz_roles_tenant_code_unique ON authz_roles (tenant, code) WHERE code <> '';
COMMENT ON TABLE authz_roles IS '角色：一组权限';
COMMENT ON COLUMN authz_roles.id IS '主键';
COMMENT ON COLUMN authz_roles.created_at IS '创建时间';
COMMENT ON COLUMN authz_roles.updated_at IS '更新时间';
COMMENT ON COLUMN authz_roles.tenant IS '空字符串为全局角色，可在任何租户和平台中分配；否则是该租户自定义的角色';
COMMENT ON COLUMN authz_roles.name IS '角色名称，在同一租户内非空唯一';
COMMENT ON COLUMN authz_roles.code IS '可选的稳定程序标识，在同一租户内非空唯一，自定义角色为空';
COMMENT ON COLUMN authz_roles.description IS '角色说明';

-- +goose Down
DROP TABLE authz_roles;
