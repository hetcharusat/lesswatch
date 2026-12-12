export function socketSessionAuth(callback) {
  callback({ token: localStorage.getItem('wt_token') || '' });
}
