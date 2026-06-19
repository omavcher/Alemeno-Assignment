# Transaction Processing Pipeline API

This is a backend pipeline built for processing transactional CSV records, normalising formatting, flagging outliers/anomalies, and generating summary reports via the Gemini 1.5 Flash LLM.

## Tech Stack
- **Backend**: Node.js (Express)
- **Database**: PostgreSQL (using Prisma ORM)
- **Job Queue**: BullMQ + Redis
- **LLM**: Google Gemini 1.5 Flash API

---

![System Architecture Diagram](architecture_diagram.png)

---

## Folder Structure
```
├── prisma/
│   └── schema.prisma       # Database schema mapping
├── src/
│   ├── api/
│   │   ├── routes.js       # Express routes for jobs
│   │   └── server.js       # Main server entrypoint
│   ├── config/
│   │   └── db.js           # Prisma client
│   ├── queue/
│   │   ├── queue.js        # BullMQ queue declaration
│   │   └── worker.js       # Background job consumer
│   ├── services/
│   │   ├── cleaning.js     # Date/currency cleaning & de-duplication
│   │   ├── anomalies.js    # Median outlier & currency checks
│   │   └── llm.js          # Gemini API classifications and summary
│   └── scripts/
│       └── test-pipeline.js # Local pipeline tester
├── .env                    # Configuration credentials
├── Dockerfile              # Docker image config
└── docker-compose.yml      # Multi-container orchestration
```

---

## Setup and Running

### 1. Configure the `.env` file
Make sure your `.env` file has the following credentials:
```env
PORT=3000
DATABASE_URL=postgresql://postgres.tgbndmqdrgusrbblcldn:[PASSWORD]@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres
REDIS_URL=rediss://default:[TOKEN]@loved-mammoth-42855.upstash.io:6379
GEMINI_API_KEY=your_gemini_api_key_here
```

### 2. Run with Docker Compose
To build and start PostgreSQL, Redis, the API server, and the worker container, run:
```bash
docker compose up --build
```
*(The API container will automatically run `npx prisma db push` to set up your tables on startup.)*

### 3. Run Locally (Alternative)
If you want to run it without Docker:
```bash
# Install dependencies
npm install

# Push schema to database
npx prisma db push

# Start the API server
npm start

# Start the background worker (in another terminal)
npm run worker
```

---

## API Endpoints & Example Curl Requests

### 1. Upload CSV (`POST /jobs/upload`)
Uploads the transactions CSV file and enqueues a background processing job.
- **PowerShell**:
  ```powershell
  curl.exe -X POST -F "file=@transactions.csv" http://localhost:3000/jobs/upload
  ```
- **Bash**:
  ```bash
  curl -X POST -F "file=@transactions.csv" http://localhost:3000/jobs/upload
  ```

### 2. Poll Job Status (`GET /jobs/:job_id/status`)
Checks if the job is `pending`, `processing`, `completed`, or `failed`.
```bash
curl http://localhost:3000/jobs/your_job_id_here/status
```

### 3. Get Full Results (`GET /jobs/:job_id/results`)
Returns the cleaned transactions list, outliers, category spend breakdown, and LLM summary narrative.
```bash
curl http://localhost:3000/jobs/your_job_id_here/results
```

### 4. List All Jobs (`GET /jobs`)
Retrieves all historical jobs. You can filter by status.
```bash
curl http://localhost:3000/jobs?status=completed
```

---

## System Design & Bottlenecks (For Technical Video Review)

### System Design Summary
- The request starts when a client uploads a CSV. The server writes the file to the shared `/uploads` volume, logs the job in PostgreSQL as `pending`, and pushes the job into BullMQ (backed by Redis).
- The worker picks up the job, changes its status to `processing`, reads the CSV, cleans the data, calculates the account medians to flag outliers, and batches the remaining uncategorized items to the Gemini API. Finally, it calls Gemini to generate a narrative summary and marks the job as `completed`.

### Bottlenecks at 100x Scale
1. **Memory Limits**: Reading massive CSV files entirely into memory using `fs.readFile` will block the event loop and crash the Node process with Out of Memory (OOM) errors.
2. **Postgres Connections**: Too many simultaneous database operations from different worker threads can exhaust the pool, causing connections to drop.
3. **LLM Rate Limits**: Piling on concurrent requests will exceed the free-tier API rate limits for Gemini (resulting in HTTP 429 errors).

### Re-engineering for Production
- Use **Node streams** (`fs.createReadStream` and `csv-parser` streams) instead of reading the entire file at once to parse data line-by-line with a low memory footprint.
- Set up **PgBouncer** to pool database connections efficiently and scale out by creating read replicas for GET requests.
- Implement **Redis caching** to save previously classified merchants so we don't call the LLM for repeat vendors, and add a strict rate-limiter on the queue worker.
