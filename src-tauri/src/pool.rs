//! 썸네일 전용 작업 풀.
//!
//! 스크롤을 빠르게 내리면 요청이 수백 개 쌓인다. 가장 최근 요청(= 지금 화면에 보이는 칸)을
//! 먼저 처리하도록 LIFO로 꺼낸다. 그래서 체감 속도가 FIFO보다 훨씬 좋다.

use std::{
    collections::VecDeque,
    panic::AssertUnwindSafe,
    sync::{Condvar, Mutex, OnceLock},
    thread,
};

type Job = Box<dyn FnOnce() + Send + 'static>;

struct Pool {
    queue: Mutex<VecDeque<Job>>,
    cv: Condvar,
}

static POOL: OnceLock<&'static Pool> = OnceLock::new();

fn pool() -> &'static Pool {
    POOL.get_or_init(|| {
        let p: &'static Pool = Box::leak(Box::new(Pool { queue: Mutex::new(VecDeque::new()), cv: Condvar::new() }));
        let n = thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
        for i in 0..n {
            let _ = thread::Builder::new().name(format!("aleph-thumb-{i}")).spawn(move || {
                loop {
                    let job = {
                        let mut q = p.queue.lock().unwrap_or_else(|e| e.into_inner());
                        loop {
                            if let Some(j) = q.pop_back() {
                                break j;
                            }
                            q = p.cv.wait(q).unwrap_or_else(|e| e.into_inner());
                        }
                    };
                    let _ = std::panic::catch_unwind(AssertUnwindSafe(job));
                }
            });
        }
        p
    })
}

pub fn spawn(job: impl FnOnce() + Send + 'static) {
    let p = pool();
    p.queue.lock().unwrap_or_else(|e| e.into_inner()).push_back(Box::new(job));
    p.cv.notify_one();
}
