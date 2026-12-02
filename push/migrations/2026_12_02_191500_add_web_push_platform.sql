-- +goose Up
ALTER TABLE push_devices
    DROP CONSTRAINT push_devices_platform_check,
    ADD CONSTRAINT push_devices_platform_check CHECK (platform IN ('android', 'ios', 'harmony', 'web'));
COMMENT ON COLUMN push_devices.platform IS '设备平台：android、ios、harmony 或 web';

-- +goose Down
DELETE FROM push_devices WHERE platform = 'web';
ALTER TABLE push_devices
    DROP CONSTRAINT push_devices_platform_check,
    ADD CONSTRAINT push_devices_platform_check CHECK (platform IN ('android', 'ios', 'harmony'));
COMMENT ON COLUMN push_devices.platform IS '设备平台：android、ios 或 harmony';
