const axios = require('axios');
const NEO = require('../models/NEO');
const cron = require('node-cron');

const NASA_API_KEY = process.env.NASA_API_KEY || 'DEMO_KEY';
const NASA_NEO_API_URL = 'https://api.nasa.gov/neo/rest/v1';

// Risk scoring algorithm
const calculateRiskScore = (neo) => {
  let score = 0;

  if (neo.is_potentially_hazardous_asteroid) {
    score += 50;
  }

  const diameter = neo.estimated_diameter?.meters?.estimated_diameter_max || 0;
  if (diameter > 1000) score += 25;
  else if (diameter > 500) score += 20;
  else if (diameter > 200) score += 15;
  else if (diameter > 100) score += 10;
  else if (diameter > 50) score += 5;

  if (neo.close_approach_data && neo.close_approach_data.length > 0) {
    const nextApproach = neo.close_approach_data[0];
    const missDistance = parseFloat(nextApproach.miss_distance?.astronomical) || 1;
    
    if (missDistance < 0.01) score += 25;
    else if (missDistance < 0.02) score += 20;
    else if (missDistance < 0.05) score += 15;
    else if (missDistance < 0.1) score += 10;
    else if (missDistance < 0.2) score += 5;
  }

  return Math.min(score, 100);
};

const getRiskLevel = (score) => {
  if (score >= 75) return 'CRITICAL';
  if (score >= 50) return 'HIGH';
  if (score >= 25) return 'MEDIUM';
  return 'LOW';
};

// Fetch data from NASA API
const fetchNEOData = async () => {
  try {
    const randomPage = Math.floor(Math.random() * 676); // NASA has ~676 pages of NEO data
    
    const response = await axios.get(
      `${NASA_NEO_API_URL}/neo/browse?api_key=${NASA_API_KEY}&page=${randomPage}&size=60`
    );

    const neos = response.data.near_earth_objects || [];

    for (const neo of neos) {
      const riskScore = calculateRiskScore(neo);
      
      await NEO.findOneAndUpdate(
        { neoId: neo.id },
        {
          neoId: neo.id,
          name: neo.name,
          isPotentiallyHazardous: neo.is_potentially_hazardous_asteroid,
          estimatedDiameter: {
            min: neo.estimated_diameter?.meters?.estimated_diameter_min,
            max: neo.estimated_diameter?.meters?.estimated_diameter_max,
            unit: 'meters'
          },
          absoluteMagnitude: neo.absolute_magnitude_h,
          riskScore,
          riskLevel: getRiskLevel(riskScore),
          nasaUrl: neo.nasa_jpl_url,
          lastUpdated: new Date()
        },
        { upsert: true, new: true }
      );
    }

    console.log(`[${new Date().toISOString()}] Successfully fetched ${neos.length} NEOs from page ${randomPage}`);
    return true;
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Error fetching NEO data:`, error.message);
    return false;
  }
};

// Rate limiting: DEMO_KEY allows ~30 req/hour, real key allows ~1000/hour
let requestCount = 0;
let lastResetTime = Date.now();
let backoffMs = 0;

const isUsingDemoKey = () => {
  return !NASA_API_KEY || NASA_API_KEY === 'DEMO_KEY';
};

const initializeScheduler = () => {
  const isDemoKey = isUsingDemoKey();
  // DEMO_KEY: 1 request every 5 minutes; real key: every 4 seconds
  const intervalMs = isDemoKey ? 300000 : 4000;
  console.log(`🔄 Initializing NASA NEO API scheduler (${isDemoKey ? 'DEMO_KEY - 12 req/hour' : 'API_KEY - 900 req/hour'})...`);

  // Initial fetch on startup
  setTimeout(async () => {
    await fetchNEOData();
  }, 5000);

  // Scheduled fetches
  const scheduleInterval = setInterval(async () => {
    if (backoffMs > 0) {
      console.log(`⏳ Rate-limited, backing off for ${backoffMs / 1000}s`);
      await new Promise(r => setTimeout(r, backoffMs));
      backoffMs = 0;
    }
    requestCount++;
    const success = await fetchNEOData();
    if (!success) {
      // Back off on failure (likely 429)
      backoffMs = isDemoKey ? 600000 : 60000;
    }
  }, intervalMs);

  // Hourly refresh via cron
  cron.schedule('0 * * * *', async () => {
    console.log('⏰ Hourly full refresh triggered');
    await fetchNEOData();
  });

  console.log('✓ NASA NEO API scheduler started');
};

// Export for use in server
module.exports = { initializeScheduler, fetchNEOData };
