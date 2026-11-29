# Job Portal Lite

FastAPI + SQLite backend, plain HTML/CSS/JS frontend.

## Run
   git clone https://github.com/inamullah-cloud/job_portal.git
cd job_portal 
    python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
    pip install -r requirements.txt
    uvicorn main:app --reload
Open http://127.0.0.1:8000

## Try it
1. Sign up as "I'm hiring" -> post a job.
2. Log out, sign up as "I'm looking for a job" -> apply with a PDF.
3. Log back in as the company -> View applicants -> Shortlist / Reject.
4. Log in as the applicant -> My applications shows the status.

API docs: http://127.0.0.1:8000/docs
