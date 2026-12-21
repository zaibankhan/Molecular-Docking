from types import SimpleNamespace

from backend.jobs import JobManager


class Queue:
    def __init__(self):
        self.claimed = False
        self.recoveries = 0

    def recover_stale_running(self):
        self.recoveries += 1
        return 0

    def claim_next_queued(self, worker_id):
        if self.claimed:
            return None
        self.claimed = True
        return {"id": "job-1", "user_id": "user-1", "config": {}}

    def heartbeat(self, job_id, worker_id):
        return True


def test_cloud_run_once_worker_processes_at_most_one_job(monkeypatch):
    queue = Queue()
    manager = JobManager(
        SimpleNamespace(worker_poll_seconds=0),
        queue,
        SimpleNamespace(enabled=True),
    )
    processed = []
    monkeypatch.setattr(manager, "_prepare_storage_inputs", lambda job: None)
    monkeypatch.setattr(manager, "_process_job", lambda job: processed.append(job["id"]))

    manager.run_worker(once=True)

    assert queue.recoveries == 1
    assert processed == ["job-1"]


def test_cloud_run_once_worker_exits_when_queue_empty():
    queue = Queue()
    queue.claimed = True
    manager = JobManager(
        SimpleNamespace(worker_poll_seconds=0),
        queue,
        SimpleNamespace(enabled=True),
    )

    manager.run_worker(once=True)

    assert queue.recoveries == 1
