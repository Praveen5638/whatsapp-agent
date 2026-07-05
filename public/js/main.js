// Simple client-side handlers for modals and dynamic forms

// Helper to open a modal by ID
function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('active');
  }
}

// Helper to close a modal by ID
function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('active');
  }
}

// General window event handling for modal clicks
window.addEventListener('click', (e) => {
  if (e.target.classList.contains('modal-overlay')) {
    e.target.classList.remove('active');
  }
});

// FAQ Edit Helper
function editFAQ(faqId, question, answer, keywords) {
  document.getElementById('edit_faq_id').value = faqId;
  document.getElementById('edit_faq_question').value = question;
  document.getElementById('edit_faq_answer').value = answer;
  document.getElementById('edit_faq_keywords').value = keywords;
  openModal('editFAQModal');
}

// Product Edit Helper
function editProduct(prodId, name, desc, price, cat, imgUrl, avail) {
  document.getElementById('edit_prod_id').value = prodId;
  document.getElementById('edit_prod_name').value = name;
  document.getElementById('edit_prod_desc').value = desc;
  document.getElementById('edit_prod_price').value = price;
  document.getElementById('edit_prod_category').value = cat;
  document.getElementById('edit_prod_image_url').value = imgUrl;
  document.getElementById('edit_prod_availability').value = avail;
  openModal('editProductModal');
}

// Lead Status Update Form Helper
function changeLeadStatus(leadId, currentStatus) {
  document.getElementById('status_lead_id').value = leadId;
  document.getElementById('status_lead_select').value = currentStatus;
  openModal('updateLeadStatusModal');
}

// Booking Status Update Form Helper
function changeBookingStatus(bookingId, currentStatus) {
  document.getElementById('status_booking_id').value = bookingId;
  document.getElementById('status_booking_select').value = currentStatus;
  openModal('updateBookingStatusModal');
}

// Automation Edit Helper
function editAutomationRule(ruleId, name, triggerType, delayHours, keyword, template) {
  document.getElementById('edit_rule_id').value = ruleId;
  document.getElementById('edit_rule_name').value = name;
  document.getElementById('edit_rule_trigger').value = triggerType;
  document.getElementById('edit_rule_delay').value = delayHours || '';
  document.getElementById('edit_rule_keyword').value = keyword || '';
  document.getElementById('edit_rule_template').value = template;
  
  // Toggle delay/keyword inputs based on trigger type
  toggleRuleFields('edit');
  
  openModal('editRuleModal');
}

// Dynamic field display for Automation Rules based on Trigger Type
function toggleRuleFields(prefix) {
  const triggerVal = document.getElementById(`${prefix}_rule_trigger`).value;
  const delayGroup = document.getElementById(`${prefix}_delay_group`);
  const keywordGroup = document.getElementById(`${prefix}_keyword_group`);
  
  if (triggerVal === 'keyword') {
    keywordGroup.style.display = 'block';
    delayGroup.style.display = 'none';
  } else {
    keywordGroup.style.display = 'none';
    delayGroup.style.display = 'block';
  }
}

// Danger Zone Confirmation Helper
function confirmAction(message, formId) {
  const confirmed = confirm(message);
  if (confirmed && formId) {
    document.getElementById(formId).submit();
  }
  return confirmed;
}
