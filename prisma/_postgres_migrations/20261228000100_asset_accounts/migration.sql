-- Default fixed asset accounts, so assets can be registered without creating ledgers first.
INSERT INTO accounts (id, code, name, group_id, system_key, is_cash, is_bank)
SELECT gen_random_uuid(), v.code, v.name, g.id, NULL, false, false
FROM (VALUES ('1510','Plant and machinery'),('1520','Vehicles'),('1530','Furniture and equipment'),('1540','Computers')) AS v(code, name)
JOIN account_groups g ON g.code = '1500'
ON CONFLICT (code) DO NOTHING;
