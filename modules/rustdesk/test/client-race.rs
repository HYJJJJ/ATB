use futures::FutureExt;

fn transport_after(ms: u64, direct: bool) -> BoxFuture<'static, ResultType<Transport>> {
    async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        Ok((if direct { "IPv6" } else { "Relay" }, (), (), direct))
    }.boxed()
}

fn attempt_after(ms: u64, direct: bool) -> BoxFuture<'static, ResultType<Attempt>> {
    async move {
        tokio::time::sleep(Duration::from_millis(ms)).await;
        Ok(((if direct { "IPv6" } else { "Relay" }, direct, (), (), "test"), (0, String::new()), false))
    }.boxed()
}

#[tokio::test(start_paused = true)]
async fn legacy_outer_keeps_direct_alive_after_fast_tcp_relay() {
    let got = outer(attempt_after(160, true), attempt_after(50, false)).await.unwrap();
    assert!(got.0.1, "outer TCP fallback cancelled a viable direct connection");
}

#[tokio::test(start_paused = true)]
async fn legacy_inner_keeps_ipv6_alive_after_fast_relay() {
    let got = inner(vec![transport_after(160, true), transport_after(50, false)], false).await.unwrap();
    assert!(got.3, "RelayResponse race cancelled a viable IPv6 connection");
}

#[tokio::test(start_paused = true)]
async fn both_legacy_races_must_preserve_the_direct_attempt() {
    let preferred = async {
        let t = inner(vec![transport_after(160, true), transport_after(60, false)], false).await?;
        Ok(((t.0, t.3, (), (), "test"), (0, String::new()), false))
    }.boxed();
    let got = outer(preferred, attempt_after(45, false)).await.unwrap();
    assert!(got.0.1, "fixing just one race still loses the direct connection");
}

#[tokio::test(start_paused = true)]
async fn unavailable_direct_uses_ready_relay_within_bounded_window() {
    let start = Instant::now();
    let got = outer(attempt_after(30_000, true), attempt_after(50, false)).await.unwrap();
    assert!(!got.0.1);
    assert!(start.elapsed() <= Duration::from_millis(2550));
}

#[tokio::test(start_paused = true)]
async fn failed_direct_does_not_hold_relay_until_deadline() {
    let direct = async {
        tokio::time::sleep(Duration::from_millis(80)).await;
        Err(anyhow!("unavailable"))
    }.boxed();
    let start = Instant::now();
    assert!(!outer(direct, attempt_after(50, false)).await.unwrap().0.1);
    assert!(start.elapsed() < Duration::from_millis(100));
}

#[tokio::test(start_paused = true)]
async fn relay_policy_still_takes_the_ready_relay() {
    let start = Instant::now();
    let got = inner(vec![transport_after(160, true), transport_after(50, false)], true).await.unwrap();
    assert!(!got.3);
    assert!(start.elapsed() < Duration::from_millis(100));
}

#[tokio::test(start_paused = true)]
async fn inner_relay_only_does_not_wait_for_nonexistent_direct() {
    let start = Instant::now();
    let got = inner(vec![transport_after(50, false)], false).await.unwrap();
    assert!(!got.3);
    assert!(start.elapsed() < Duration::from_millis(100));
}
