module.exports = {
  apps: [
    {
      name: 'omnibot',
      script: 'index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '350M',
      restart_delay: 4000,
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
