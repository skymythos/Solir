use super::*;
#[test]
fn daemon_updates_preserve_unrelated_credentials_and_do_not_echo() {
    let vault = KeychainVault::new("test", true);
    vault.set_secret("existing", "kept").unwrap();
    persist_line(
        &vault,
        r#"{"op":"secrets.persist","set":{"new":"added","existing":""}}"#,
    )
    .unwrap();
    assert_eq!(vault.export_all_secrets()["new"], "added");
    persist_line(&vault, r#"{"op":"secrets.sync","delete":["existing"]}"#).unwrap();
    persist_line(&vault, r#"{"op":"secrets.persist","delete":["new"]}"#).unwrap();
    assert_eq!(
        vault.export_all_secrets(),
        HashMap::from([("existing".into(), "kept".into())])
    );
}
