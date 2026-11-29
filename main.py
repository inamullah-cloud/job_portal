"""Job Portal Lite - FastAPI backend (SQLite, token auth, PDF CV upload)."""
import hashlib
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE = Path(__file__).parent
DB_PATH = BASE / "portal.db"
UPLOAD_DIR = BASE / "uploads"
UPLOAD_DIR.mkdir(exist_ok=True)
MAX_CV_BYTES = 5 * 1024 * 1024

app = FastAPI(title="Job Portal Lite")


# ---------- database ----------
def init_db() -> None:
    con = sqlite3.connect(DB_PATH)
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            salt TEXT NOT NULL,
            pw_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('company', 'applicant'))
        );
        CREATE TABLE IF NOT EXISTS tokens (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id INTEGER NOT NULL REFERENCES users(id),
            title TEXT NOT NULL,
            location TEXT NOT NULL,
            job_type TEXT NOT NULL,
            description TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS applications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id INTEGER NOT NULL REFERENCES jobs(id),
            applicant_id INTEGER NOT NULL REFERENCES users(id),
            note TEXT NOT NULL DEFAULT '',
            cv_file TEXT NOT NULL,
            cv_name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'applied'
                CHECK (status IN ('applied', 'shortlisted', 'rejected')),
            created_at TEXT NOT NULL,
            UNIQUE (job_id, applicant_id)
        );
        """
    )
    con.commit()
    con.close()


init_db()


def get_db():
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    try:
        yield con
        con.commit()
    finally:
        con.close()


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def hash_pw(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode(), bytes.fromhex(salt), 200_000
    ).hex()


# ---------- auth ----------
def user_from_header(authorization: Optional[str], db: sqlite3.Connection):
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization[7:]
    return db.execute(
        "SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token = ?",
        (token,),
    ).fetchone()


def optional_user(authorization: Optional[str] = Header(None), db=Depends(get_db)):
    return user_from_header(authorization, db)


def current_user(authorization: Optional[str] = Header(None), db=Depends(get_db)):
    user = user_from_header(authorization, db)
    if not user:
        raise HTTPException(401, "Please log in to continue.")
    return user


def require_role(role: str):
    def checker(user=Depends(current_user)):
        if user["role"] != role:
            raise HTTPException(403, f"Only {role} accounts can do this.")
        return user

    return checker


def public_user(u) -> dict:
    return {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"]}


class RegisterIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    email: str = Field(min_length=5, max_length=120, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    password: str = Field(min_length=6, max_length=100)
    role: Literal["company", "applicant"]


class LoginIn(BaseModel):
    email: str
    password: str


@app.post("/api/register")
def register(data: RegisterIn, db=Depends(get_db)):
    email = data.email.lower()
    if db.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
        raise HTTPException(409, "An account with this email already exists.")
    salt = secrets.token_hex(16)
    cur = db.execute(
        "INSERT INTO users (name, email, salt, pw_hash, role) VALUES (?,?,?,?,?)",
        (data.name.strip(), email, salt, hash_pw(data.password, salt), data.role),
    )
    return _issue_token(db, cur.lastrowid)


@app.post("/api/login")
def login(data: LoginIn, db=Depends(get_db)):
    user = db.execute("SELECT * FROM users WHERE email = ?", (data.email.lower(),)).fetchone()
    if not user or not secrets.compare_digest(
        user["pw_hash"], hash_pw(data.password, user["salt"])
    ):
        raise HTTPException(401, "Email or password is incorrect.")
    return _issue_token(db, user["id"])


def _issue_token(db, user_id: int) -> dict:
    token = secrets.token_urlsafe(32)
    db.execute("INSERT INTO tokens (token, user_id) VALUES (?, ?)", (token, user_id))
    user = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return {"token": token, "user": public_user(user)}


@app.get("/api/me")
def me(user=Depends(current_user)):
    return public_user(user)


@app.post("/api/logout", status_code=204)
def logout(authorization: Optional[str] = Header(None), db=Depends(get_db)):
    if authorization and authorization.startswith("Bearer "):
        db.execute("DELETE FROM tokens WHERE token = ?", (authorization[7:],))


# ---------- jobs ----------
class JobIn(BaseModel):
    title: str = Field(min_length=3, max_length=100)
    location: str = Field(min_length=2, max_length=80)
    job_type: Literal["Full-time", "Part-time", "Contract", "Internship"]
    description: str = Field(min_length=10, max_length=4000)


@app.get("/api/jobs")
def list_jobs(q: str = "", user=Depends(optional_user), db=Depends(get_db)):
    like = f"%{q.strip()}%"
    rows = db.execute(
        """
        SELECT j.*, u.name AS company_name
        FROM jobs j JOIN users u ON u.id = j.company_id
        WHERE j.title LIKE ? OR j.location LIKE ? OR u.name LIKE ?
        ORDER BY j.id DESC
        """,
        (like, like, like),
    ).fetchall()
    applied = set()
    if user and user["role"] == "applicant":
        applied = {
            r["job_id"]
            for r in db.execute(
                "SELECT job_id FROM applications WHERE applicant_id = ?", (user["id"],)
            )
        }
    return [{**dict(r), "applied": r["id"] in applied} for r in rows]


@app.post("/api/jobs", status_code=201)
def create_job(data: JobIn, user=Depends(require_role("company")), db=Depends(get_db)):
    cur = db.execute(
        "INSERT INTO jobs (company_id, title, location, job_type, description, created_at)"
        " VALUES (?,?,?,?,?,?)",
        (user["id"], data.title.strip(), data.location.strip(), data.job_type,
         data.description.strip(), now()),
    )
    return {"id": cur.lastrowid}


@app.get("/api/my/jobs")
def my_jobs(user=Depends(require_role("company")), db=Depends(get_db)):
    rows = db.execute(
        """
        SELECT j.*,
               COUNT(a.id) AS applicant_count,
               SUM(CASE WHEN a.status = 'shortlisted' THEN 1 ELSE 0 END) AS shortlisted_count
        FROM jobs j LEFT JOIN applications a ON a.job_id = j.id
        WHERE j.company_id = ?
        GROUP BY j.id ORDER BY j.id DESC
        """,
        (user["id"],),
    ).fetchall()
    return [{**dict(r), "shortlisted_count": r["shortlisted_count"] or 0} for r in rows]


@app.get("/api/jobs/{job_id}/applications")
def job_applications(job_id: int, user=Depends(require_role("company")), db=Depends(get_db)):
    job = db.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
    if not job or job["company_id"] != user["id"]:
        raise HTTPException(404, "Job not found.")
    rows = db.execute(
        """
        SELECT a.id, a.note, a.cv_name, a.status, a.created_at,
               u.name AS applicant_name, u.email AS applicant_email
        FROM applications a JOIN users u ON u.id = a.applicant_id
        WHERE a.job_id = ? ORDER BY a.id DESC
        """,
        (job_id,),
    ).fetchall()
    return [dict(r) for r in rows]


# ---------- applications ----------
@app.post("/api/jobs/{job_id}/apply", status_code=201)
async def apply(
    job_id: int,
    note: str = Form("", max_length=1000),
    cv: UploadFile = File(...),
    user=Depends(require_role("applicant")),
    db=Depends(get_db),
):
    if not db.execute("SELECT 1 FROM jobs WHERE id = ?", (job_id,)).fetchone():
        raise HTTPException(404, "Job not found.")
    if db.execute(
        "SELECT 1 FROM applications WHERE job_id = ? AND applicant_id = ?",
        (job_id, user["id"]),
    ).fetchone():
        raise HTTPException(409, "You already applied to this job.")

    content = await cv.read(MAX_CV_BYTES + 1)
    if len(content) > MAX_CV_BYTES:
        raise HTTPException(413, "CV is too large. Maximum size is 5 MB.")
    if not content.startswith(b"%PDF"):  # check the real file header, not just the name
        raise HTTPException(400, "CV must be a PDF file.")

    stored = f"{uuid.uuid4().hex}.pdf"
    (UPLOAD_DIR / stored).write_bytes(content)
    db.execute(
        "INSERT INTO applications (job_id, applicant_id, note, cv_file, cv_name, created_at)"
        " VALUES (?,?,?,?,?,?)",
        (job_id, user["id"], note.strip(), stored, Path(cv.filename or "cv.pdf").name, now()),
    )
    return {"ok": True}


@app.get("/api/my/applications")
def my_applications(user=Depends(require_role("applicant")), db=Depends(get_db)):
    rows = db.execute(
        """
        SELECT a.id, a.status, a.created_at, a.cv_name,
               j.title, j.location, j.job_type, c.name AS company_name
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        JOIN users c ON c.id = j.company_id
        WHERE a.applicant_id = ? ORDER BY a.id DESC
        """,
        (user["id"],),
    ).fetchall()
    return [dict(r) for r in rows]


class StatusIn(BaseModel):
    status: Literal["applied", "shortlisted", "rejected"]


@app.patch("/api/applications/{app_id}")
def update_status(
    app_id: int, data: StatusIn, user=Depends(require_role("company")), db=Depends(get_db)
):
    row = db.execute(
        "SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id"
        " WHERE a.id = ? AND j.company_id = ?",
        (app_id, user["id"]),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Application not found.")
    db.execute("UPDATE applications SET status = ? WHERE id = ?", (data.status, app_id))
    return {"ok": True}


@app.get("/api/applications/{app_id}/cv")
def download_cv(app_id: int, user=Depends(current_user), db=Depends(get_db)):
    row = db.execute(
        """
        SELECT a.cv_file, a.cv_name, a.applicant_id, j.company_id
        FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?
        """,
        (app_id,),
    ).fetchone()
    # only the applicant who uploaded it or the company that owns the job
    if not row or user["id"] not in (row["applicant_id"], row["company_id"]):
        raise HTTPException(404, "CV not found.")
    return FileResponse(
        UPLOAD_DIR / row["cv_file"], media_type="application/pdf", filename=row["cv_name"]
    )


# Frontend (must be mounted last so /api routes win)
app.mount("/", StaticFiles(directory=BASE / "static", html=True), name="static")
