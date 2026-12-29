(() => {
  const participation = {
    shake: '至少计 1 次',
    minority: '至少投 1 票',
    xindong: '至少答 1 题',
    avg23: '至少交 1 次',
  };

  window.awardRule = slug => {
    const eligibility = participation[slug];
    if (!eligibility) return '';
    return slug === 'shake'
      ? `${eligibility}算有效参与。参与奖从前 50% 随机抽。`
      : `${eligibility}算有效参与。冠亚季军按排名发奖，参与奖从其余有效参与者的前 50% 随机抽。`;
  };
})();
