import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import jobRoutes from './routes.js';

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

app.use('/jobs', jobRoutes);

app.get('/', (req, res) => {
  res.json({
    message: 'Welcome to the AI-Powered Transaction Processing Pipeline API!',
    status: 'healthy',
    endpoints: {
      upload: 'POST /jobs/upload',
      status: 'GET /jobs/:job_id/status',
      results: 'GET /jobs/:job_id/results',
      list: 'GET /jobs'
    }
  });
});

app.listen(port, () => {
  console.log(`🚀 API Server is running on http://localhost:${port}`);
});
