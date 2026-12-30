INSERT INTO accounts (id, code, name, group_id, system_key, is_cash, is_bank)
SELECT gen_random_uuid(), v.code, v.name, g.id, v.sk, false, false FROM (VALUES
 ('6960','Balances written off','6000','WRITE_OFF'),
 ('4010','Balances written back','4000','WRITE_BACK')
) AS v(code,name,grp,sk) JOIN account_groups g ON g.code = v.grp ON CONFLICT DO NOTHING;
